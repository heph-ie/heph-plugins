import { it, expect, vi } from "vitest";
import { register } from "./host";
import type { RpcMethodSpec } from "@heph/plugin-sdk/host";
function setup() {
  const handlers: Record<string, RpcMethodSpec["handler"]> = {};
  const dispatch = vi.fn(async () => ({ rootPath: "/resolved" }));
  const run = vi.fn(async () => "{}");
  register(
    { rpc: { dispatch, register: (s) => (handlers[s.method] = s.handler) } },
    run,
  );
  return { handlers, run, dispatch };
}
it("registers all methods and resolves thread roots or explicit worktrees", async () => {
  const { handlers, run, dispatch } = setup();
  expect(Object.keys(handlers).sort()).toEqual([
    "github.createPr",
    "github.failedCheckLogs",
    "github.issueDetail",
    "github.overview",
    "github.prDetail",
  ]);
  const target = { workspaceId: "w", threadId: "t" };
  await handlers["github.issueDetail"]({ ...target, number: 1 });
  expect(dispatch).toHaveBeenCalledWith("workspace.resolveRoot", target);
  expect(run.mock.calls[0]).toContain("/resolved");
  await handlers["github.failedCheckLogs"]({
    ...target,
    worktreePath: "/work",
    runId: 1,
  });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[1]).toContain("/work");
});
it("rejects invalid scopes and payloads without spawning", async () => {
  const { handlers, run } = setup();
  for (const [name, p] of Object.entries({
    overview: { worktreePath: "relative" },
    prDetail: { number: 0 },
    issueDetail: { number: [] },
    failedCheckLogs: { runId: "--help" },
    createPr: { title: "t", body: "", draft: 1 },
  })) {
    await expect(
      handlers["github." + name]({ workspaceId: "w", ...p }),
    ).rejects.toThrow();
  }
  await expect(handlers["github.overview"]({})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
