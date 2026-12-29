import type { HephHostContext } from "@heph/plugin-sdk/host";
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
export function register(ctx: Pick<HephHostContext, "rpc">, run?: Runner) {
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
        const optional = (v: unknown) =>
          v === undefined ? undefined : string(v);
        const workspaceId = string(p.workspaceId),
          threadId = optional(p.threadId);
        const path =
          optional(p.worktreePath) ??
          (
            (await ctx.rpc.dispatch("workspace.resolveRoot", {
              workspaceId,
              threadId,
            })) as { rootPath: string }
          ).rootPath;
        if (!isAbsolute(string(path)))
          throw Error("Expected absolute workspace path");
        const api = github(path, run);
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
