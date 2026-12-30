// ../../tools/abortable.ts
async function abortable(operation, signal) {
  if (!signal) return operation;
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, operation]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// src/host.ts
import { isAbsolute as isAbsolute2 } from "node:path";

// src/tools.ts
import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync
} from "node:fs";
import { mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, dirname, isAbsolute, relative, basename } from "node:path";
import { homedir } from "node:os";
var engines = ["pdflatex", "xelatex", "lualatex", "tectonic"];
var location = (home = homedir(), platform = process.platform) => join(home, platform === "darwin" ? "Library/TinyTeX" : ".TinyTeX");
function children(dir) {
  try {
    return readdirSync(dir).map((s) => join(dir, s));
  } catch {
    return [];
  }
}
function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
function detect(engine = "pdflatex", saved = "", home = homedir(), path = process.env.PATH ?? "", system = true) {
  const tiny = [
    ...children(join(location(home), "bin")),
    ...children(join(home, ".TinyTeX/bin"))
  ];
  const dirs = [
    saved,
    ...tiny,
    ...path.split(":"),
    ...system ? [
      "/Library/TeX/texbin",
      ...children("/usr/local/texlive").flatMap(
        (p) => children(join(p, "bin"))
      )
    ] : []
  ].filter((p) => isAbsolute(p));
  const installedTools = {}, missingTools = [];
  for (const tool of ["latexmk", ...engines, "tlmgr"]) {
    const file = dirs.map((d) => join(d, tool)).find(executable);
    if (file) installedTools[tool] = file;
    else missingTools.push(tool);
  }
  const tinytexBinDir = tiny.find((d) => executable(join(d, "tlmgr"))) ?? null;
  return {
    ready: !!installedTools[engine] && (engine === "tectonic" || !!installedTools.latexmk),
    engine,
    latexmkPath: installedTools.latexmk ?? null,
    tinytexInstalled: !!tinytexBinDir,
    tinytexBinDir,
    installedTools,
    missingTools,
    platform: process.platform,
    destination: location(home)
  };
}
var run = (cmd, args, cwd, signal, line, bin = "") => new Promise((ok, fail) => {
  signal.throwIfAborted();
  const child = spawn(cmd, args, {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: homedir(),
      TMPDIR: process.env.TMPDIR,
      LANG: process.env.LANG ?? "en_US.UTF-8",
      XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      PATH: [bin, dirname(cmd), process.env.PATH].filter(Boolean).join(":"),
      openout_any: "p",
      openin_any: "p",
      shell_escape: "f"
    }
  });
  const stop = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  child.stdout.on("data", (b) => line(b.toString()));
  child.stderr.on("data", (b) => line(b.toString()));
  child.on("error", fail);
  child.on("close", (code) => {
    signal.removeEventListener("abort", stop);
    ok(code ?? 1);
  });
});
async function download(file, signal, line) {
  const platform = process.platform === "darwin" ? "darwin" : process.platform === "linux" && ["arm64", "x64"].includes(process.arch) ? "linux-" + (process.arch === "arm64" ? "arm64" : "x86_64") : null;
  if (!platform) throw Error("Unsupported platform");
  const release = await fetch(
    "https://api.github.com/repos/rstudio/tinytex-releases/releases/latest",
    { signal }
  );
  if (!release.ok) throw Error("Release unavailable");
  const { assets } = await release.json();
  const asset = assets.find(
    (a) => a.name.startsWith("TinyTeX-1-" + platform + "-v") && a.name.endsWith(".tar.xz")
  );
  if (!asset?.digest || !asset.browser_download_url.startsWith(
    "https://github.com/rstudio/tinytex-releases/releases/download/"
  ))
    throw Error("Missing archive");
  const res = await fetch(asset.browser_download_url, { signal });
  if (!res.ok || !res.body || !res.url.startsWith("https:"))
    throw Error("Download failed");
  const fd = await open(file, "wx", 384);
  const hash = createHash("sha256");
  let n = 0, last = 0;
  try {
    const reader = res.body.getReader();
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > 5e8) throw Error("Archive too large");
      hash.update(value);
      await fd.writeFile(value);
      if (n - last > 5e6) {
        line(Math.floor(n / 1e6) + " MB\n");
        last = n;
      }
    }
  } finally {
    await fd.close();
  }
  if ("sha256:" + hash.digest("hex") !== asset.digest)
    throw Error("Digest mismatch");
}
async function install(dest, signal, line, runner = run, get = download) {
  await mkdir(dirname(dest), { recursive: true });
  const stage = await mkdtemp(join(dirname(dest), ".heph-tex-"));
  const archive = join(stage, "release.tar.xz");
  const existing = lstatSync(dest, { throwIfNoEntry: false });
  try {
    if (existing && !existing.isDirectory()) throw Error("Unsafe destination");
    const root = existing ? dest : join(stage, "tex");
    async function checked(cmd, args) {
      signal.throwIfAborted();
      if (await runner(cmd, args, stage, signal, line) !== 0)
        throw Error("Tool failed");
      signal.throwIfAborted();
    }
    if (!existing) {
      line("TinyTeX-1 \u2193\n");
      await get(archive, signal, line);
      await mkdir(root);
      await checked("/usr/bin/tar", [
        "-xf",
        archive,
        "--strip-components=1",
        "-C",
        root
      ]);
    }
    const bin = children(join(root, "bin")).find(
      (p) => executable(join(p, "tlmgr"))
    );
    if (!bin || !realpathSync(bin).startsWith(realpathSync(root) + "/"))
      throw Error("Missing tlmgr");
    await checked(join(bin, "tlmgr"), ["--version"]);
    if (!executable(join(bin, "latexmk")))
      await checked(join(bin, "tlmgr"), ["install", "latexmk"]);
    await checked(join(bin, "latexmk"), ["-v"]);
    await checked(join(bin, "pdflatex"), ["--version"]);
    if (!existing) {
      if (lstatSync(dest, { throwIfNoEntry: false }))
        throw Error("Destination changed");
      await rename(root, dest);
    }
    return join(dest, "bin", basename(bin));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
function diagnostics(log) {
  return log.split(/\r?\n/).flatMap((message) => {
    const match = /^(.+?\.tex):(\d+):\s*(.*)/.exec(message);
    return match || /^!|warning|overfull|underfull/i.test(message) ? [
      {
        file: match?.[1],
        line: match ? Number(match[2]) : void 0,
        severity: /warning|overfull|underfull/i.test(message) ? "warning" : "error",
        message: match?.[3] ?? message
      }
    ] : [];
  }).slice(0, 100);
}
async function build(root, selected, status, signal, runner = run) {
  const start = Date.now();
  if (!status.ready) throw Error("SETUP_REQUIRED");
  const safe = (p) => !isAbsolute(p) && !p.split("/").some((c) => c === ".." || c.startsWith("-")) && !/[\x00-\x1f$%`"\\;&|<>]/.test(p) && /\.tex$/i.test(p) && lstatSync(join(root, p), { throwIfNoEntry: false })?.isFile() && realpathSync(join(root, p)) === join(realpathSync(root), p);
  let file = selected;
  if (!file) {
    for (const f of /* @__PURE__ */ new Set([
      "main.tex",
      "paper.tex",
      ...readdirSync(root).sort()
    ])) {
      if (!safe(f)) continue;
      const fd = await open(join(root, f), "r");
      try {
        const { buffer } = await fd.read(Buffer.alloc(65536), 0, 65536, 0);
        if (/^[ \t]*\\documentclass/m.test(buffer.toString())) {
          file = f;
          break;
        }
      } finally {
        await fd.close();
      }
    }
  }
  if (!file || !safe(file)) throw Error("SELECT_MAIN_TEX");
  const cwd = dirname(join(root, file)), name = basename(file);
  const pdf = join(cwd, name.replace(/\.tex$/i, ".pdf"));
  signal.throwIfAborted();
  const prior = lstatSync(pdf, { throwIfNoEntry: false });
  if (prior && (!prior.isFile() || prior.nlink !== 1))
    throw Error("UNSAFE_OUTPUT");
  const { engine, installedTools } = status;
  const tectonic = engine === "tectonic";
  const args = tectonic ? ["--untrusted", name] : [
    "-norc",
    engine === "pdflatex" ? "-pdf" : "-" + engine,
    "-interaction=nonstopmode",
    "-file-line-error",
    "-no-shell-escape",
    name
  ];
  let logExcerpt = "";
  const code = await runner(
    tectonic ? installedTools.tectonic : installedTools.latexmk,
    args,
    cwd,
    signal,
    (s) => {
      logExcerpt = (logExcerpt + s).slice(-24e3);
    },
    dirname(installedTools[engine])
  );
  const ok = !signal.aborted && code === 0 && !!lstatSync(pdf, { throwIfNoEntry: false })?.isFile() && realpathSync(pdf) === join(realpathSync(root), relative(root, pdf));
  return {
    ok,
    pdfRelativePath: ok ? relative(root, pdf) : null,
    durationMs: Date.now() - start,
    logExcerpt,
    diagnostics: diagnostics(logExcerpt)
  };
}

// src/host.ts
function apply(ctx) {
  let installer;
  const builds = /* @__PURE__ */ new Map();
  let phase = "idle", log = "";
  const status = () => ({ phase, log });
  const tools = () => detect(
    ctx.storage.readJson("engine"),
    ctx.storage.readJson("tinytex")
  );
  function rpc(name, fn) {
    ctx.rpc.register({
      method: "latex." + name,
      handler: (raw) => fn(raw)
    });
  }
  rpc("detect", tools);
  rpc("engine", ({ engine }) => {
    if (!engines.includes(engine)) throw Error("INVALID_ENGINE");
    ctx.storage.writeJson("engine", engine);
    return tools();
  });
  rpc("installStatus", status);
  rpc("cancelInstall", () => {
    installer?.abort();
    return status();
  });
  rpc("installTinyTex", ({ confirmed }) => {
    if (confirmed !== true || installer) throw Error("CONFIRM_INSTALL");
    installer = new AbortController();
    const signal = AbortSignal.any([
      installer.signal,
      AbortSignal.timeout(9e5)
    ]);
    phase = "running";
    log = "";
    void install(location(), signal, (s) => {
      log = (log + s).slice(-8e3);
    }).then((bin) => {
      ctx.storage.writeJson("tinytex", bin);
      phase = "done";
    }).catch(() => {
      phase = signal.aborted ? "cancelled" : "failed";
    }).finally(() => {
      installer = void 0;
    });
    return status();
  });
  rpc(
    "cancelBuild",
    ({ workspaceId, jobId }) => {
      const job = builds.get(workspaceId);
      if (!jobId || !job || job.jobId !== jobId)
        throw Error("BUILD_UNAVAILABLE");
      job.controller.abort();
      return { jobId };
    }
  );
  rpc(
    "buildPdf",
    async ({
      workspaceId,
      threadId,
      file,
      jobId
    }) => {
      if (typeof jobId !== "string" || !jobId.trim() || builds.has(workspaceId))
        throw Error("BUILD_UNAVAILABLE");
      const controller = new AbortController();
      builds.set(workspaceId, { jobId, controller });
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(12e4)
      ]);
      try {
        const { rootPath } = await abortable(
          ctx.rpc.dispatch("workspace.resolveRoot", { workspaceId, threadId }),
          signal
        );
        signal.throwIfAborted();
        if (!isAbsolute2(rootPath)) throw Error("BUILD_UNAVAILABLE");
        return await build(rootPath, file, tools(), signal);
      } catch (e) {
        if (signal.aborted)
          throw Error(controller.signal.aborted ? "CANCELLED" : "TIMEOUT");
        throw e;
      } finally {
        builds.delete(workspaceId);
      }
    }
  );
  return () => {
    installer?.abort();
    for (const job of builds.values()) job.controller.abort();
  };
}
export {
  apply as default
};
