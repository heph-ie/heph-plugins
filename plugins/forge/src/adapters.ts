import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { https, type Account, type Platform } from "./accounts";
import { run } from "./secrets";

export type Item = {
  number: number;
  title: string;
  body: string;
  url: string;
  status: string;
  log?: string;
};
export type Input = {
  number?: number;
  title?: string;
  body?: string;
  base?: string;
  issue?: boolean;
};
export type Target = {
  provider: Platform;
  host: string;
  serverUrl: string;
  repo: string;
  branch: string;
  sha: string;
  url: string;
  account?: Account;
};
export interface Adapter {
  capabilities: { reviews: boolean; issues: boolean; checks: boolean };
  validate(p: Input): void;
  test(): Promise<boolean>;
  list(issue: boolean): Promise<Item[]>;
  detail(n: number, issue: boolean): Promise<Item>;
  checks(): Promise<Item[]>;
  create(p: Input): Promise<Item>;
  comment(p: Input): Promise<Item>;
}
export const unsupported = () => {
  throw Error("UNSUPPORTED_CAPABILITY");
};
export function redact(s: string, token = "") {
  return mask(s, token).slice(0, 12000);
}
function mask(s: string, token = "") {
  return (token ? s.replaceAll(token, "[redacted]") : s)
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /(?:authorization|password|passwd|secret|token|api[_-]?key)\s*["']?\s*[:=]\s*[^\n]+|(?:basic|bearer)\s+\S+|(?:gh[pousr]_|github_pat_|glpat-|sk-|AKIA)[\w-]+|https?:\/\/[^/\s]+@/gi,
      "[redacted]",
    );
}

// Isolated Git config and a private, short-lived credential helper. No
// workspace hooks, inherited helpers, redirects or secret-bearing arguments.
export async function probe(url: string, username: string, token: string) {
  const u = https(url);
  const dir = await mkdtemp(join(tmpdir(), "forge-"));
  const socket = join(dir, "auth");
  const server = createServer((c) => {
    c.on("error", () => {});
    c.end("username=" + username + "\npassword=" + token + "\n\n");
  });
  try {
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(socket, ok);
    });
    const helper = `!f() { if test "$1" = get; then "$FORGE_NODE" -e 'require("node:net").connect(process.env.FORGE_SOCKET).pipe(process.stdout)'; fi; }; f`;
    await promisify(execFile)(
      "git",
      [
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=" + helper,
        "-c",
        "http.followRedirects=false",
        "ls-remote",
        "--",
        u.href,
        "HEAD",
      ],
      {
        cwd: dir,
        timeout: 20000,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          FORGE_NODE: process.execPath,
          FORGE_SOCKET: socket,
        },
      },
    );
    return true;
  } catch {
    throw Error("AUTH_INVALID");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v : []);
export async function adapter(
  t: Target,
  secret?: string,
  request = fetch,
  cli = run,
  signal?: AbortSignal,
): Promise<Adapter> {
  signal?.throwIfAborted();
  const { provider, serverUrl, repo, branch, sha } = t;
  const lab = provider === "gitlab",
    tea = provider === "gitea",
    gh = provider === "github";
  if (!gh && !lab && !tea)
    return {
      capabilities: { reviews: false, issues: false, checks: false },
      validate: unsupported,
      test: async () => {
        if (!secret || !t.account) throw Error("SECRET_UNAVAILABLE");
        return probe(t.url, t.account.username, secret);
      },
      list: unsupported,
      detail: unsupported,
      create: unsupported,
      checks: unsupported,
      comment: unsupported,
    };
  if (t.account && !secret) throw Error("SECRET_UNAVAILABLE");
  if (!secret && gh)
    secret = await cli(
      "gh",
      ["auth", "token", "--hostname", t.host],
      "",
      signal,
    ).catch(() => undefined);
  signal?.throwIfAborted();
  if (!secret) throw Error("SECRET_UNAVAILABLE");
  const token = secret;
  const api = lab
    ? serverUrl + "/api/v4"
    : tea
      ? serverUrl + "/api/v1"
      : serverUrl === "https://github.com"
        ? "https://api.github.com"
        : serverUrl + "/api/v3";
  const enc = encodeURIComponent;
  if (repo.split("/").some((p) => p === ".." || p === "."))
    throw Error("INVALID_REMOTE");
  const root = lab
    ? "/projects/" + enc(repo)
    : "/repos/" + repo.split("/").map(enc).join("/");
  function validate({ base, title, body }: Input) {
    for (const text of [base, title, body]) {
      if (
        text !== undefined &&
        (typeof text !== "string" || mask(text, token) !== text)
      )
        throw Error("SENSITIVE_DRAFT");
    }
  }
  function deadline(ms: number) {
    const timeout = AbortSignal.timeout(ms);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }
  async function call(
    path: string,
    body?: Row,
    log = false,
    global = false,
  ): Promise<Row> {
    const active = deadline(20000);
    active.throwIfAborted();
    function interrupted(error: unknown): never {
      if (body && active.aborted) throw Error("WRITE_OUTCOME_UNKNOWN");
      throw error;
    }
    const res = await request(api + (global ? "" : root) + path, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      signal: active,
      headers: {
        Authorization: (tea ? "token " : "Bearer ") + token,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(interrupted);
    let response = res;
    if (log && gh && res.status === 302) {
      const url = httpsLog(res.headers.get("location"));
      response = await request(url, {
        redirect: "error",
        signal: deadline(15000),
      });
    }
    if (response.status === 401) throw Error("AUTH_INVALID");
    if (!response.ok) throw Error("FORGE_REQUEST_FAILED");
    if (log) {
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let text = "";
      if (reader)
        try {
          for (let i = 0; i < 256; i++) {
            const chunk = await reader.read();
            if (chunk.done) break;
            text = (text + decoder.decode(chunk.value, { stream: true })).slice(
              -12000,
            );
          }
        } finally {
          await reader.cancel();
        }
      return { log: redact(text, token) };
    }
    return (await response.json().catch(interrupted)) as Row;
  }
  function item(r: Row): Item {
    const clean = (v: unknown) => redact(String(v ?? ""), token);
    return {
      number: Number(r.iid ?? r.number ?? r.id),
      title: clean(r.title ?? r.name ?? r.context),
      body: clean(r.description ?? r.body),
      url: clean(r.web_url ?? r.html_url),
      status: clean(r.conclusion ?? r.status ?? r.state),
    };
  }
  const path = (issue = false) =>
    issue ? "/issues" : lab ? "/merge_requests" : "/pulls";
  const ref = enc(sha || branch);
  let statuses: Row[] | undefined;
  if (tea && repo) {
    for (const path of [
      "/actions/tasks?limit=30",
      "/commits/" + ref + "/statuses",
    ]) {
      try {
        const result = await call(path);
        if (!Array.isArray(result) && !Array.isArray(result.tasks)) continue;
        statuses = rows(result.tasks ?? result).filter(
          (r) => !r.head_sha || r.head_sha === sha,
        );
        break;
      } catch {}
    }
  }
  return {
    validate,
    capabilities: { reviews: true, issues: true, checks: !tea || !!statuses },
    async test() {
      return !!(await call("/user", undefined, false, true)).id;
    },
    async list(issue) {
      return rows(
        await call(
          path(issue) +
            "?state=" +
            (lab ? "opened" : "open") +
            (tea && issue ? "&type=issues" : ""),
        ),
      )
        .filter((r) => !issue || !r.pull_request)
        .map(item);
    },
    async detail(n, issue) {
      if (!Number.isSafeInteger(n) || n < 1) throw Error("INVALID_NUMBER");
      const p = path(issue) + "/" + n;
      const result = item(await call(p));
      const comments = await call(
        lab ? p + "/notes" : "/issues/" + n + "/comments",
      ).catch(() => []);
      result.body = redact(
        [result.body, ...rows(comments).map((c) => item(c).body)].join("\n\n"),
        token,
      );
      return result;
    },
    async checks() {
      if (tea) return statuses?.map(item) ?? unsupported();
      const pipeline = lab
        ? rows(await call("/pipelines?sha=" + ref))[0]
        : undefined;
      if (lab && !pipeline) return [];
      const runs = lab
        ? rows(await call("/pipelines/" + Number(pipeline!.id) + "/jobs"))
        : rows((await call("/commits/" + ref + "/check-runs")).check_runs);
      const result = runs.map((r) => {
        const normalized = item(r);
        // A check run ID need not equal a GitHub Actions job ID.
        const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(
          String(r.details_url ?? ""),
        );
        return job ? { ...normalized, number: Number(job[1]) } : normalized;
      });
      await Promise.all(
        result
          .filter((r) => ["failed", "failure"].includes(r.status))
          .slice(0, 3)
          .map(async (r) => {
            try {
              r.log = String(
                (
                  await call(
                    lab
                      ? "/jobs/" + r.number + "/trace"
                      : "/actions/jobs/" + r.number + "/logs",
                    undefined,
                    true,
                  )
                ).log,
              );
            } catch {
              /* CI provider may restrict log access. */
            }
          }),
      );
      return result;
    },
    async create({ base, title, body }) {
      validate({ base, title, body });
      if (!base || !title || !branch || !sha) throw Error("INVALID_BRANCH");
      const remote = await call(
        (lab ? "/repository/branches/" : "/branches/") + enc(branch),
      );
      const commit = remote.commit as Row;
      if ((lab ? commit?.id : (commit?.sha ?? commit?.id)) !== sha)
        throw Error("PUSH_HEAD_FIRST");
      return item(
        await call(
          path(),
          lab
            ? {
                title,
                description: body,
                target_branch: base,
                source_branch: branch,
              }
            : { title, body, base, head: branch },
        ),
      );
    },
    async comment({ issue, number, body }) {
      validate({ body });
      if (!number || !Number.isSafeInteger(number) || number < 1 || !body)
        throw Error("INVALID_COMMENT");
      return item(
        await call(
          lab
            ? path(issue) + "/" + number + "/notes"
            : "/issues/" + number + "/comments",
          { body },
        ),
      );
    },
  };
}
function httpsLog(raw: string | null) {
  if (!raw || new URL(raw).protocol !== "https:") throw Error("INVALID_LOG");
  return raw;
}
