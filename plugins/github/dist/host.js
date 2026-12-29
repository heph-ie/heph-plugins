// src/host.ts
import { isAbsolute } from "node:path";

// src/gh.ts
import { execFile } from "node:child_process";
var execute = (file, args, cwd, stdin) => new Promise((resolve, reject) => {
  const env = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GH_PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0"
  };
  delete env.GH_REPO;
  const child = execFile(
    file,
    args,
    {
      cwd,
      env,
      timeout: 3e4,
      maxBuffer: 16 * 1024 * 1024,
      encoding: "utf8"
    },
    (error, out, err) => {
      if (!error) return resolve(out);
      reject(
        Object.assign(
          new Error(
            err.trim().slice(-1024) || file + " failed (" + error.code + ")"
          ),
          { code: error.code }
        )
      );
    }
  );
  if (stdin !== void 0) {
    child.stdin?.on("error", reject);
    child.stdin?.end(stdin);
  }
});
function normalize(c) {
  const detailsUrl = c.detailsUrl || c.targetUrl;
  return {
    name: c.name || c.context || "CI",
    status: c.status || c.state || "PENDING",
    conclusion: c.conclusion || c.state || "",
    detailsUrl,
    runId: detailsUrl?.match(/\/actions\/runs\/([1-9]\d*)(?=[/?#]|$)/)?.[1]
  };
}
function normalizePr({ statusCheckRollup, ...pr }) {
  return { ...pr, checks: (statusCheckRollup ?? []).map(normalize) };
}
function numeric(value) {
  if (typeof value !== "string" && typeof value !== "number" || !/^([1-9]\d*)$/.test(String(value)) || !Number.isSafeInteger(Number(value)))
    throw Error("Expected a positive integer");
  return String(value);
}
var common = "number,title,url,author,updatedAt";
var fields = common + ",headRefName,isDraft,statusCheckRollup";
function github(cwd, run = execute) {
  const gh = (...args) => run("gh", args, cwd);
  const json = async (...args) => JSON.parse(await gh(...args));
  const branchName = async () => (await run("git", ["branch", "--show-current"], cwd)).trim();
  return {
    branchName,
    async comment({
      kind,
      number,
      body
    }) {
      if (kind !== "pr" && kind !== "issue" || typeof number !== "number" || typeof body !== "string" || !body.trim() || body.includes("\0"))
        throw Error("Invalid GitHub comment");
      const output = await run(
        "gh",
        [kind, "comment", numeric(number), "--body-file", "-"],
        cwd,
        body
      );
      return { url: output.trim() };
    },
    async overview() {
      try {
        await gh("auth", "status");
      } catch (e) {
        return {
          status: e.code === "ENOENT" ? "missing_cli" : "unauthenticated"
        };
      }
      let repo;
      try {
        repo = await json(
          "repo",
          "view",
          "--json",
          "nameWithOwner,url"
        );
      } catch {
        return { status: "not_github_repo" };
      }
      const list = ["list", "--state", "open", "--limit", "30", "--json"];
      const [branch, raw, issues] = await Promise.all([
        branchName(),
        json("pr", ...list, fields),
        json("issue", ...list, common + ",labels")
      ]);
      const prs = raw.map(normalizePr);
      let linkedPr = prs.find((p) => p.headRefName === branch);
      if (branch && !linkedPr) {
        const [match] = await json(
          "pr",
          "list",
          "--state",
          "open",
          "--head",
          branch,
          "--limit",
          "1",
          "--json",
          fields
        );
        if (match) linkedPr = normalizePr(match);
      }
      return { status: "ready", repo, branch, linkedPr, prs, issues };
    },
    async prDetail(number) {
      const id = numeric(number);
      const [pr, pages] = await Promise.all([
        json(
          "pr",
          "view",
          id,
          "--json",
          fields + ",body,reviews,comments,state,additions,deletions,changedFiles"
        ),
        json(
          "api",
          "--paginate",
          "--slurp",
          "repos/{owner}/{repo}/pulls/" + id + "/comments?per_page=100"
        )
      ]);
      return {
        ...normalizePr(pr),
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changedFiles,
        body: pr.body,
        state: pr.state,
        reviews: pr.reviews,
        comments: pr.comments,
        reviewComments: pages.flat().map(({ body, user, path, line, html_url }) => ({
          body,
          author: user,
          path,
          line,
          url: html_url
        }))
      };
    },
    async failedChecks(number) {
      const pr = await json(
        "pr",
        "view",
        numeric(number),
        "--json",
        "statusCheckRollup"
      );
      const checks = (pr.statusCheckRollup ?? []).map(normalize).filter(
        (c) => [
          "FAILURE",
          "ERROR",
          "TIMED_OUT",
          "ACTION_REQUIRED",
          "STARTUP_FAILURE",
          "CANCELLED",
          "STALE"
        ].includes(c.conclusion)
      );
      const ids = [
        ...new Set(checks.flatMap((c) => c.runId ? [c.runId] : []))
      ];
      const runs = await Promise.all(
        ids.slice(0, 3).map(async (runId) => ({
          runId,
          ...await this.failedCheckLogs(runId)
        }))
      );
      return { checks, runs, omittedRuns: ids.length - runs.length };
    },
    async failedCheckLogs(runId) {
      const bytes = Buffer.from(
        await gh("run", "view", numeric(runId), "--log-failed")
      );
      let start = Math.max(0, bytes.length - 24 * 1024);
      while ((bytes[start] & 192) === 128) start++;
      return { logs: bytes.toString("utf8", start), truncated: start > 0 };
    },
    async createPr({ title, body, base, draft }) {
      const head = await branchName();
      if (!head) throw Error("Check out a branch before creating a PR.");
      const output = await gh(
        "pr",
        "create",
        "--head",
        head,
        "--title",
        title,
        "--body",
        body,
        ...base ? ["--base", base] : [],
        ...draft ? ["--draft"] : []
      );
      const match = output.match(/https:\/\/[^\s]+\/pull\/(\d+)/);
      if (!match)
        throw Error(
          "Could not read the created PR URL. Refresh before retrying."
        );
      return { url: match[0], number: Number(match[1]) };
    },
    issueDetail: (number) => json(
      "issue",
      "view",
      numeric(number),
      "--json",
      common + ",body,labels,assignees,comments"
    )
  };
}

// src/host.ts
function string(value, empty = false) {
  if (typeof value !== "string" || value.includes("\0") || !empty && !value.trim())
    throw Error("Invalid GitHub parameter");
  return value;
}
var optional = (v) => v === void 0 ? void 0 : string(v);
function register(ctx, run) {
  async function repository(p) {
    const workspaceId = string(p.workspaceId), threadId = optional(p.threadId);
    const path = optional(p.worktreePath) ?? (await ctx.rpc.dispatch("workspace.resolveRoot", {
      workspaceId,
      threadId
    })).rootPath;
    if (!isAbsolute(string(path)))
      throw Error("Expected absolute workspace path");
    return github(path, run);
  }
  if (ctx.agentTools) registerTools(ctx.agentTools, repository);
  for (const name of [
    "overview",
    "prDetail",
    "issueDetail",
    "failedCheckLogs",
    "createPr"
  ]) {
    ctx.rpc.register({
      method: "github." + name,
      async handler(input) {
        if (!input || typeof input !== "object" || Array.isArray(input))
          throw Error("Invalid request");
        const p = input;
        const api = await repository(p);
        switch (name) {
          case "overview":
            return api.overview();
          case "failedCheckLogs":
            return api.failedCheckLogs(numeric(p.runId));
          case "prDetail":
          case "issueDetail":
            return api[name](Number(numeric(p.number)));
          case "createPr":
            if (p.draft !== void 0 && typeof p.draft !== "boolean")
              throw Error("Invalid draft flag");
            return api.createPr({
              title: string(p.title),
              body: string(p.body, true),
              base: optional(p.base),
              draft: p.draft
            });
        }
      }
    });
  }
}
function apply(ctx) {
  register(ctx);
}
var preview = (body) => body.length > 500 ? body.slice(0, 500) + "\u2026" : body;
var numberField = {
  number: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
};
var textField = { type: "string", pattern: "\\S" };
function parseNumber(value) {
  if (typeof value !== "number") throw Error("Expected a positive integer");
  return Number(numeric(value));
}
function registerTools(registry, repository) {
  function tool(name, description, properties, required, parse, invoke, confirm) {
    function parseInput(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !Object.hasOwn(properties, k)))
        throw Error("Invalid GitHub input");
      return parse(raw);
    }
    registry.register({
      name,
      description,
      inputJsonSchema: {
        type: "object",
        properties,
        required,
        additionalProperties: false
      },
      parseInput,
      risk: confirm ? "confirm" : "read",
      roleScope: confirm ? "lead" : "all",
      confirmSummary: confirm ? (raw, caller) => confirm(parseInput(raw), caller) : void 0,
      async handler(raw, caller) {
        const input = parseInput(raw);
        const result = await invoke(await repository(caller), input);
        return confirm ? result : { ...result, _untrustedData: true };
      }
    });
  }
  tool(
    "github_overview",
    "List open PRs, issues and current branch CI status.",
    {},
    [],
    () => ({}),
    (api) => api.overview()
  );
  for (const [name, description, method] of [
    [
      "github_pr_detail",
      "Read a PR's description, reviews, comments, diff stats and checks.",
      "prDetail"
    ],
    [
      "github_issue_detail",
      "Read an issue's body, labels and comments.",
      "issueDetail"
    ],
    [
      "github_failed_checks",
      "Read failing checks and log tails for up to three Actions runs by PR number.",
      "failedChecks"
    ]
  ]) {
    tool(
      name,
      description,
      numberField,
      ["number"],
      (p) => ({ number: parseNumber(p.number) }),
      (api, p) => api[method](p.number)
    );
  }
  tool(
    "github_create_pr",
    "Create a PR from the current branch. Defaults to draft.",
    {
      title: textField,
      body: { type: "string" },
      base: textField,
      draft: { type: "boolean", default: true }
    },
    ["title"],
    (p) => {
      if (p.draft !== void 0 && typeof p.draft !== "boolean")
        throw Error("Invalid draft flag");
      return {
        title: string(p.title),
        body: p.body === void 0 ? "" : string(p.body, true),
        base: optional(p.base),
        draft: p.draft ?? true
      };
    },
    (api, p) => api.createPr(p),
    async (p, caller) => ({
      title: `Create ${p.draft ? "draft" : "ready"} PR: ${p.title}`,
      detail: `Head: ${await (await repository(caller)).branchName()}
Base: ${p.base ?? "repository default"}

${preview(p.body)}`
    })
  );
  tool(
    "github_comment",
    "Post a comment on a PR or issue.",
    {
      ...numberField,
      kind: { type: "string", enum: ["pr", "issue"] },
      body: textField
    },
    ["kind", "number", "body"],
    (p) => {
      const kind = p.kind;
      if (kind !== "pr" && kind !== "issue")
        throw Error("Invalid comment target");
      return {
        kind,
        number: parseNumber(p.number),
        body: string(p.body)
      };
    },
    (api, p) => api.comment(p),
    (p) => ({
      title: `Comment on ${p.kind === "pr" ? "PR" : "Issue"} #${p.number}`,
      detail: preview(p.body)
    })
  );
}
export {
  apply as default,
  register
};
