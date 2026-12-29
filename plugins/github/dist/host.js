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
  async function repository() {
    const { nameWithOwner, defaultBranchRef } = await json("repo", "view", "--json", "nameWithOwner,defaultBranchRef");
    if (!/^[\w.-]+\/[\w.-]+$/.test(nameWithOwner))
      throw Error("Cannot identify GitHub repository");
    return { repo: nameWithOwner, baseBranch: defaultBranchRef?.name };
  }
  const headSha = async () => (await run("git", ["rev-parse", "--verify", "HEAD"], cwd)).trim();
  const stale = () => Error(
    "Stale approval: repository, branch or HEAD changed. Request fresh approval."
  );
  async function verifyRepo(repo) {
    if ((await repository()).repo !== repo) throw stale();
  }
  return {
    async prepareComment() {
      return (await repository()).repo;
    },
    async preparePr(base) {
      const current = await repository();
      const headBranch = await branchName();
      const sha = await headSha();
      const baseBranch = base ?? current.baseBranch;
      if (!headBranch || !sha || !baseBranch)
        throw Error("Cannot determine PR head or base branch.");
      return { repo: current.repo, headBranch, headSha: sha, baseBranch };
    },
    async comment({
      kind,
      number,
      body
    }, repo) {
      if (kind !== "pr" && kind !== "issue" || typeof number !== "number" || typeof body !== "string" || !body.trim() || body.includes("\0"))
        throw Error("Invalid GitHub comment");
      if (repo) await verifyRepo(repo);
      const output = await run(
        "gh",
        [
          kind,
          "comment",
          numeric(number),
          "--body-file",
          "-",
          ...repo ? ["--repo", repo] : []
        ],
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
    async createPr({ title, body, base, draft }, target) {
      if (target) {
        await verifyRepo(target.repo);
        if (await branchName() !== target.headBranch || await headSha() !== target.headSha)
          throw stale();
        base = target.baseBranch;
      }
      const head = target?.headBranch ?? await branchName();
      if (!head) throw Error("Check out a branch before creating a PR.");
      const output = await gh(
        "pr",
        "create",
        ...target ? ["--repo", target.repo] : [],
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
    const { rootPath: path } = await ctx.rpc.dispatch(
      "workspace.resolveRoot",
      { workspaceId, threadId }
    );
    if (!isAbsolute(string(path)))
      throw Error("Expected absolute workspace path");
    if (p.worktreePath !== void 0 && string(p.worktreePath) !== path)
      throw Error("Worktree path does not match resolved workspace root");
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
  function tool(name, description, properties, required, parse, invoke, prepareAction) {
    function parseInput(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !Object.hasOwn(properties, k)))
        throw Error("Invalid GitHub input");
      return parse(raw);
    }
    const prepare = prepareAction ? async (raw, caller) => {
      const input = parseInput(raw);
      return prepareAction(await repository(caller), input);
    } : void 0;
    const pending = /* @__PURE__ */ new WeakMap();
    const spec = {
      name,
      description,
      inputJsonSchema: {
        type: "object",
        properties,
        required,
        additionalProperties: false
      },
      parseInput,
      risk: prepare ? "confirm" : "read",
      roleScope: prepare ? "lead" : "all",
      prepare,
      confirmSummary: prepare ? async (raw, caller) => {
        const action = await prepare(raw, caller);
        pending.set(raw, { caller, action });
        return action.confirm;
      } : void 0,
      async handler(raw, caller) {
        if (prepare) {
          const saved = pending.get(raw);
          pending.delete(raw);
          if (saved) {
            if (saved.caller.workspaceId !== caller.workspaceId || saved.caller.threadId !== caller.threadId || saved.caller.worktreePath !== caller.worktreePath)
              throw Error(
                "Stale approval: workspace changed. Request fresh approval."
              );
            return saved.action.execute();
          }
          return (await prepare(raw, caller)).execute();
        }
        const input = parseInput(raw);
        return {
          ...await invoke(await repository(caller), input),
          _untrustedData: true
        };
      }
    };
    registry.register(spec);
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
    void 0,
    async (api, p) => {
      const target = await api.preparePr(p.base);
      return {
        confirm: {
          title: `Create ${p.draft ? "draft" : "ready"} PR: ${p.title}`,
          detail: `Repository: ${target.repo}
Head: ${target.headBranch} (${target.headSha})
Base: ${target.baseBranch}

${preview(p.body)}`
        },
        execute: () => api.createPr(p, target)
      };
    }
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
    void 0,
    async (api, p) => {
      const repo = await api.prepareComment();
      return {
        confirm: {
          title: `Comment on ${p.kind === "pr" ? "PR" : "Issue"} #${p.number} in ${repo}`,
          detail: preview(p.body)
        },
        execute: () => api.comment(p, repo)
      };
    }
  );
}
export {
  apply as default,
  register
};
