// @vitest-environment node
import { it, expect, vi, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  detect,
  location,
  build,
  install,
  diagnostics,
  type Runner,
} from "./tools";
import apply from "./host";
import type { HephHostContext, RpcMethodSpec } from "@heph/plugin-sdk/host";
const dirs: string[] = [];
function temp() {
  const d = mkdtempSync(join(tmpdir(), "latex-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tools(dir: string, names = ["latexmk", "tlmgr", "pdflatex"]) {
  mkdirSync(dir, { recursive: true });
  for (const name of names)
    writeFileSync(join(dir, name), "fixture", { mode: 0o700 });
}
const signal = new AbortController().signal;
it("detects PATH and TinyTeX without shell changes", () => {
  const d = temp(),
    bin = join(location(d), "bin", "universal-darwin");
  expect(detect("pdflatex", "", d, "", false).ready).toBe(false);
  tools(bin);
  expect(detect("pdflatex", "", d, "", false)).toMatchObject({
    ready: true,
    tinytexInstalled: true,
    tinytexBinDir: bin,
  });
  tools(d, ["tectonic"]);
  expect(detect("tectonic", "", d, d, false).ready).toBe(true);
});
it("installs in staging and adds a missing latexmk", async () => {
  const dest = location(temp());
  const runner = vi.fn<Runner>(async (cmd, args, cwd) => {
    const bin = join(cwd, "tex", "bin", "test");
    if (cmd.endsWith("tar")) tools(bin, ["tlmgr", "pdflatex"]);
    if (args[0] === "install") tools(bin, ["latexmk"]);
    return 0;
  });
  const get = vi.fn(async () => {});
  expect(await install(dest, signal, vi.fn(), runner, get)).toBe(
    join(dest, "bin", "test"),
  );
  expect(get).toHaveBeenCalledOnce();
  expect(runner.mock.calls.map((x) => x[1])).toContainEqual([
    "install",
    "latexmk",
  ]);
});
it("cancels with no published files", async () => {
  const job = new AbortController(),
    d = temp();
  await expect(
    install(join(d, "dest"), job.signal, vi.fn(), vi.fn(), async () => {
      job.abort();
    }),
  ).rejects.toThrow();
  expect(readdirSync(d)).toEqual([]);
});
it("requires explicit setup confirmation", () => {
  const methods: Record<string, RpcMethodSpec> = {};
  apply({
    rpc: { register: (m: RpcMethodSpec) => (methods[m.method] = m) },
  } as unknown as HephHostContext);
  expect(() =>
    methods["latex.installTinyTex"].handler({ confirmed: false }),
  ).toThrow("CONFIRM_INSTALL");
  expect(methods["latex.installStatus"].handler({})).toMatchObject({
    phase: "idle",
  });
});
it.each(["pdflatex", "xelatex", "lualatex", "tectonic"] as const)(
  "chooses documentclass and runs %s",
  async (engine) => {
    const d = temp();
    tools(d, ["latexmk", engine]);
    writeFileSync(join(d, "main.tex"), "% fragment");
    writeFileSync(join(d, "paper.tex"), "\\documentclass{article}");
    const runner = vi.fn<Runner>(async (cmd, args, cwd, signal, line) => {
      expect(args.at(-1)).toBe("paper.tex");
      if (engine !== "tectonic") expect(args).toContain("-norc");
      line("LaTeX Warning: label missing");
      writeFileSync(join(cwd, "paper.pdf"), "pdf");
      return 0;
    });
    const status = detect(engine, "", d, d, false);
    expect(await build(d, undefined, status, signal, runner)).toMatchObject({
      ok: true,
      pdfRelativePath: "paper.pdf",
      diagnostics: [{ severity: "warning" }],
    });
    symlinkSync(join(d, "paper.tex"), join(d, "link.tex"));
    for (const p of ["../paper.tex", "link.tex", "/tmp/main.tex"])
      await expect(build(d, p, status, signal, runner)).rejects.toThrow();
    expect(runner).toHaveBeenCalledOnce();
  },
);
it("parses errors and warnings", () => {
  expect(
    diagnostics("main.tex:37: Broken\n! Undefined\nOverfull box"),
  ).toMatchObject([
    { file: "main.tex", line: 37, severity: "error" },
    { severity: "error" },
    { severity: "warning" },
  ]);
});
it("reports failed and aborted builds without previewing a stale PDF", async () => {
  const d = temp();
  tools(d);
  writeFileSync(join(d, "main.tex"), "\\documentclass{article}");
  writeFileSync(join(d, "main.pdf"), "old");
  const job = new AbortController();
  const result = await build(
    d,
    "main.tex",
    detect("pdflatex", "", d, d, false),
    job.signal,
    async (cmd, args, cwd, signal, line) => {
      line("main.tex:12: missing reference");
      job.abort();
      return 0;
    },
  );
  expect(result).toMatchObject({
    ok: false,
    pdfRelativePath: null,
    diagnostics: [{ line: 12 }],
  });
});
it("does not replace an existing installation or follow a symlink", async () => {
  const dir = temp(),
    dest = join(dir, "tex");
  const runner = vi.fn<Runner>(),
    get = vi.fn();
  symlinkSync(temp(), dest);
  await expect(install(dest, signal, vi.fn(), runner, get)).rejects.toThrow(
    "Unsafe destination",
  );
  expect(get).not.toHaveBeenCalled();
  expect(runner).not.toHaveBeenCalled();
});
it("reserves a cancellable build before resolving root", async () => {
  const methods: Record<string, RpcMethodSpec> = {};
  const dispatch = vi.fn(() => new Promise(() => {}));
  apply({
    rpc: { register: (m: RpcMethodSpec) => (methods[m.method] = m), dispatch },
  } as unknown as HephHostContext);
  const build = methods["latex.buildPdf"].handler,
    cancel = methods["latex.cancelBuild"].handler;
  const p = { workspaceId: "w", jobId: "one" };
  const pending = build(p);
  await expect(build({ ...p, jobId: "two" })).rejects.toThrow(
    "BUILD_UNAVAILABLE",
  );
  expect(() => cancel({ workspaceId: "w" })).toThrow();
  expect(() => cancel({ ...p, jobId: "two" })).toThrow();
  cancel(p);
  await expect(pending).rejects.toThrow("CANCELLED");
  expect(dispatch).toHaveBeenCalledOnce();
});
