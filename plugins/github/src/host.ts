import type {
  AgentToolCallerContext,
  AgentToolSpec,
  HephHostContext,
} from "@heph/plugin-sdk/host";
import { isAbsolute } from "node:path";
import { github, numeric, type Runner } from "./gh";

function string(value: unknown, empty = false) {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    (!empty && !value.trim())
  )
    throw Error("Invalid GitHub parameter");
  return value;
}
const optional = (v: unknown) => (v === undefined ? undefined : string(v));
type Context = Pick<HephHostContext, "rpc"> & {
  agentTools?: Pick<HephHostContext["agentTools"], "register">;
};
export function register(ctx: Context, run?: Runner) {
  async function repository(p: {
    workspaceId?: unknown;
    threadId?: unknown;
    worktreePath?: unknown;
  }) {
    const workspaceId = string(p.workspaceId),
      threadId = optional(p.threadId);
    const { rootPath: path } = (await ctx.rpc.dispatch(
      "workspace.resolveRoot",
      { workspaceId, threadId },
    )) as { rootPath: string };
    if (!isAbsolute(string(path)))
      throw Error("Expected absolute workspace path");
    if (p.worktreePath !== undefined && string(p.worktreePath) !== path)
      throw Error("Worktree path does not match resolved workspace root");
    return github(path, run);
  }
  if (ctx.agentTools) registerTools(ctx.agentTools, repository);
  for (const name of [
    "overview",
    "prDetail",
    "issueDetail",
    "failedCheckLogs",
    "createPr",
  ] as const) {
    ctx.rpc.register({
      method: "github." + name,
      async handler(input) {
        if (!input || typeof input !== "object" || Array.isArray(input))
          throw Error("Invalid request");
        const p = input as Record<string, unknown>;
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
            if (p.draft !== undefined && typeof p.draft !== "boolean")
              throw Error("Invalid draft flag");
            return api.createPr({
              title: string(p.title),
              body: string(p.body, true),
              base: optional(p.base),
              draft: p.draft,
            });
        }
      },
    });
  }
}
export default function apply(ctx: HephHostContext) {
  register(ctx);
}

type Prepared = {
  confirm: { title: string; detail: string };
  execute(): Promise<object>;
};
type Api = ReturnType<typeof github>;
const preview = (body: string) =>
  body.length > 500 ? body.slice(0, 500) + "…" : body;
const numberField = {
  number: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
};
const textField = { type: "string", pattern: "\\S" };
function parseNumber(value: unknown) {
  if (typeof value !== "number") throw Error("Expected a positive integer");
  return Number(numeric(value));
}
function registerTools(
  registry: NonNullable<Context["agentTools"]>,
  repository: (caller: AgentToolCallerContext) => Promise<Api>,
) {
  function tool<T>(
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    parse: (p: Record<string, unknown>) => T,
    invoke: ((api: Api, input: T) => Promise<object>) | undefined,
    prepareAction?: (api: Api, input: T) => Promise<Prepared>,
  ) {
    function parseInput(raw: unknown) {
      if (
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        Object.keys(raw).some((k) => !Object.hasOwn(properties, k))
      )
        throw Error("Invalid GitHub input");
      return parse(raw as Record<string, unknown>);
    }
    const prepare = prepareAction
      ? async (raw: unknown, caller: AgentToolCallerContext) => {
          const input = parseInput(raw);
          return prepareAction(await repository(caller), input);
        }
      : undefined;
    // Legacy hosts pass the same parsed input through confirmation and execution.
    const pending = new WeakMap<
      object,
      { caller: AgentToolCallerContext; action: Prepared }
    >();
    const spec: AgentToolSpec = {
      name,
      description,
      inputJsonSchema: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
      parseInput,
      risk: prepare ? "confirm" : "read",
      roleScope: prepare ? "lead" : "all",
      prepare,
      confirmSummary: prepare
        ? async (raw, caller) => {
            const action = await prepare(raw, caller);
            pending.set(raw as object, { caller, action });
            return action.confirm;
          }
        : undefined,
      async handler(raw, caller) {
        if (prepare) {
          const saved = pending.get(raw as object);
          pending.delete(raw as object);
          if (saved) {
            if (
              saved.caller.workspaceId !== caller.workspaceId ||
              saved.caller.threadId !== caller.threadId ||
              saved.caller.worktreePath !== caller.worktreePath
            )
              throw Error(
                "Stale approval: workspace changed. Request fresh approval.",
              );
            return saved.action.execute();
          }
          return (await prepare(raw, caller)).execute();
        }
        const input = parseInput(raw);
        return {
          ...(await invoke!(await repository(caller), input)),
          _untrustedData: true,
        };
      },
    };
    registry.register(spec);
  }
  tool(
    "github_overview",
    "List open PRs, issues and current branch CI status.",
    {},
    [],
    () => ({}),
    (api) => api.overview(),
  );
  for (const [name, description, method] of [
    [
      "github_pr_detail",
      "Read a PR's description, reviews, comments, diff stats and checks.",
      "prDetail",
    ],
    [
      "github_issue_detail",
      "Read an issue's body, labels and comments.",
      "issueDetail",
    ],
    [
      "github_failed_checks",
      "Read failing checks and log tails for up to three Actions runs by PR number.",
      "failedChecks",
    ],
  ] as const) {
    tool(
      name,
      description,
      numberField,
      ["number"],
      (p) => ({ number: parseNumber(p.number) }),
      (api, p) => api[method](p.number),
    );
  }
  tool(
    "github_create_pr",
    "Create a PR from the current branch. Defaults to draft.",
    {
      title: textField,
      body: { type: "string" },
      base: textField,
      draft: { type: "boolean", default: true },
    },
    ["title"],
    (p) => {
      if (p.draft !== undefined && typeof p.draft !== "boolean")
        throw Error("Invalid draft flag");
      return {
        title: string(p.title),
        body: p.body === undefined ? "" : string(p.body, true),
        base: optional(p.base),
        draft: p.draft ?? true,
      };
    },
    undefined,
    async (api, p) => {
      const target = await api.preparePr(p.base);
      return {
        confirm: {
          title: `Create ${p.draft ? "draft" : "ready"} PR: ${p.title}`,
          detail: `Repository: ${target.repo}\nHead: ${target.headBranch} (${target.headSha})\nBase: ${target.baseBranch}\n\n${preview(p.body)}`,
        },
        execute: () => api.createPr(p, target),
      };
    },
  );
  tool(
    "github_comment",
    "Post a comment on a PR or issue.",
    {
      ...numberField,
      kind: { type: "string", enum: ["pr", "issue"] },
      body: textField,
    },
    ["kind", "number", "body"],
    (p) => {
      const kind = p.kind;
      if (kind !== "pr" && kind !== "issue")
        throw Error("Invalid comment target");
      return {
        kind,
        number: parseNumber(p.number),
        body: string(p.body),
      } as const;
    },
    undefined,
    async (api, p) => {
      const repo = await api.prepareComment();
      return {
        confirm: {
          title: `Comment on ${p.kind === "pr" ? "PR" : "Issue"} #${p.number} in ${repo}`,
          detail: preview(p.body),
        },
        execute: () => api.comment(p, repo),
      };
    },
  );
}
