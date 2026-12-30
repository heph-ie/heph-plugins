import { abortable } from "../../../tools/abortable";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAbsolute } from "node:path";
import type { HephHostContext } from "@heph/plugin-sdk/host";
import { select, overleaf, type State, type Platform } from "./accounts";
import type { Target } from "./adapters";
export type Scope = {
  workspaceId: string;
  threadId?: string;
  worktreePath?: string;
  remoteName?: string;
};
export function statusRecords(status: string) {
  const fields = status.split("\0");
  const records: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i];
    records.push(line);
    // Porcelain v2 type 2 (rename/copy) has an extra original pathname.
    if (line.startsWith("2 ")) i++;
  }
  return records;
}
export async function repository(
  ctx: HephHostContext,
  state: State,
  p: Scope,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { rootPath } = (await abortable(
    ctx.rpc.dispatch("workspace.resolveRoot", {
      workspaceId: p.workspaceId,
      threadId: p.threadId,
    }),
    signal,
  )) as { rootPath: string };
  if (!isAbsolute(rootPath) || (p.worktreePath && p.worktreePath !== rootPath))
    throw Error("INVALID_ROOT");
  async function git(...args: string[]) {
    signal?.throwIfAborted();
    return (
      await promisify(execFile)(
        "git",
        ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
        { cwd: rootPath, signal, maxBuffer: 4_000_000, timeout: 10000 },
      )
    ).stdout.replace(/\n$/, "");
  }
  // Never ascend into a parent repository from a nested workspace.
  if (await git("rev-parse", "--show-prefix")) throw Error("INVALID_ROOT");
  const status = await git(
    "status",
    "--porcelain=v2",
    "--branch",
    "--untracked-files=all",
    "-z",
  );
  const lines = statusRecords(status);
  const field = (key: string) =>
    lines
      .find((l) => l.startsWith("# branch." + key + " "))
      ?.slice(key.length + 10) ?? "";
  const branch = field("head").replace("(detached)", ""),
    sha = field("oid").replace("(initial)", "");
  const upstream = field("upstream");
  const [ahead, behind] = field("ab")
    .split(" ")
    .map((n) => Math.abs(Number(n)));
  const remotes = (await git("remote")).split("\n").filter(Boolean);
  const remoteName =
    p.remoteName ||
    remotes
      .sort((a, b) => b.length - a.length)
      .find((n) => upstream.startsWith(n + "/")) ||
    (remotes.includes("origin") ? "origin" : remotes[0]);
  const raw =
    remoteName && remotes.includes(remoteName)
      ? await git("remote", "get-url", "--", remoteName)
      : "";
  const normalized = raw
    .replace(/^git@([\w.-]+):/, "ssh://$1/")
    .replace(/^ssh:\/\/git@/, "ssh://");
  const url = /^(https|ssh):\/\//.test(normalized)
    ? new URL(normalized)
    : undefined;
  if (url && (url.username || url.password || url.search || url.hash))
    throw Error("INVALID_REMOTE");
  const host = url?.host ?? "";
  const identity = url?.href ?? "";
  let account,
    error = "";
  try {
    if (url) account = select(state, identity, p.workspaceId);
  } catch (e) {
    error = (e as Error).message;
  }
  const provider: Platform =
    account?.provider ??
    (host === "github.com"
      ? "github"
      : host === "gitlab.com"
        ? "gitlab"
        : host === "git.overleaf.com"
          ? "overleaf"
          : "generic");
  const serverUrl = account?.serverUrl ?? "https://" + host;
  const prefix = account ? new URL(serverUrl).pathname.replace(/\/$/, "") : "";
  const repo = decodeURIComponent(
    (url?.pathname ?? "")
      .slice(prefix.length)
      .replace(/^\//, "")
      .replace(/\.git$/, ""),
  );
  if (prefix && !url?.pathname.startsWith(prefix + "/"))
    error = "INVALID_REMOTE";
  const target: Target = {
    provider,
    host,
    serverUrl,
    repo,
    branch,
    sha,
    url: identity,
    account,
  };
  const changed = lines
    .filter((l) => /^[12u?] /.test(l))
    .map((l) =>
      l
        .split(" ")
        .slice(l[0] === "?" ? 1 : l[0] === "1" ? 8 : l[0] === "2" ? 9 : 10)
        .join(" "),
    )
    .filter((f) => /\.(tex|bib|png|jpe?g|eps|svg|pdf|webp|tiff?)$/i.test(f));
  const pdfs =
    provider === "overleaf"
      ? (await git("ls-files", "--cached", "--others", "-z", "--", "*.pdf"))
          .split("\0")
          .filter(Boolean)
          .slice(0, 100)
      : [];
  return {
    target,
    key: JSON.stringify(target),
    remoteName,
    remotes,
    upstream,
    ahead: ahead || 0,
    behind: behind || 0,
    changed,
    pdfs,
    error,
    conflicts: lines.some((l) => l.startsWith("u ")),
    webUrl:
      provider === "overleaf"
        ? overleaf(identity, serverUrl, account?.webUrl).webUrl
        : undefined,
  };
}
export type Snapshot = Awaited<ReturnType<typeof repository>>;
