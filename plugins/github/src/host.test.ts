import { it, expect, vi } from "vitest";
import { register } from "./host";
import type {
  RpcMethodSpec,
  AgentToolCallerContext,
  AgentToolSpec,
} from "@heph/plugin-sdk/host";
import type { Runner } from "./gh";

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

const caller: AgentToolCallerContext = {
  workspaceId: "w",
  threadId: "t",
  channelId: "c",
  agentProfileId: "lead",
  permissionPolicy: "ask",
  isSubagent: false,
  signal: new AbortController().signal,
};
function agents(...responses: string[]) {
  const tools: Record<string, AgentToolSpec> = {};
  const dispatch = vi.fn(async () => ({ rootPath: "/resolved" }));
  const run = vi.fn<Runner>(async () => responses.shift() ?? "{}");
  register(
    {
      rpc: { dispatch, register() {} },
      agentTools: {
        register(s) {
          tools[s.name] = s;
        },
      },
    },
    run,
  );
  return { tools, run, dispatch };
}
it("advertises four public reads and two lead confirmations", () => {
  const { tools } = agents();
  expect(Object.keys(tools).sort()).toEqual([
    "github_comment",
    "github_create_pr",
    "github_failed_checks",
    "github_issue_detail",
    "github_overview",
    "github_pr_detail",
  ]);
  for (const s of Object.values(tools)) {
    expect(s.inputJsonSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
    expect(s.parseInput).toBeTypeOf("function");
    if (["github_comment", "github_create_pr"].includes(s.name)) {
      expect(s).toMatchObject({ risk: "confirm", roleScope: "lead" });
      expect(s.confirmSummary).toBeTypeOf("function");
    } else expect(s).toMatchObject({ risk: "read", roleScope: "all" });
  }
});
it("frames overview and resolves branch CI in the caller worktree", async () => {
  const { tools, dispatch, run } = agents(
    "",
    "{}",
    "dev",
    '[{"headRefName":"dev","statusCheckRollup":[{"state":"SUCCESS"}]}]',
    '[{"number":3}]',
  );
  expect(
    await tools.github_overview.handler(
      {},
      { ...caller, worktreePath: "/tree" },
    ),
  ).toMatchObject({
    _untrustedData: true,
    branch: "dev",
    linkedPr: { checks: [{ conclusion: "SUCCESS" }] },
    issues: [{ number: 3 }],
  });
  expect(dispatch).not.toHaveBeenCalled();
  expect(run.mock.calls.every((c) => c[2] === "/tree")).toBe(true);
});
it("frames PR details, issue content and failing logs from the resolved thread", async () => {
  const check = {
    conclusion: "FAILURE",
    detailsUrl: "https://github.com/a/b/actions/runs/99",
  };
  const pr = {
    body: "description",
    additions: 5,
    deletions: 1,
    changedFiles: 2,
    statusCheckRollup: [check],
  };
  const issue = {
    labels: [{ name: "bug" }],
    comments: [{ body: "note" }],
    body: "issue",
  };
  const { tools, run, dispatch } = agents(
    JSON.stringify(pr),
    '[[{"body":"inline"}]]',
    JSON.stringify(issue),
    JSON.stringify(pr),
    "failure",
  );
  const read = (name: string) => tools[name].handler({ number: 7 }, caller);
  expect(await read("github_pr_detail")).toMatchObject({
    _untrustedData: true,
    body: "description",
    additions: 5,
    deletions: 1,
    changedFiles: 2,
    checks: [check],
    reviewComments: [{ body: "inline" }],
  });
  expect(run.mock.calls[0][1].at(-1)).toContain(
    "additions,deletions,changedFiles",
  );
  expect(await read("github_issue_detail")).toMatchObject({
    ...issue,
    _untrustedData: true,
  });
  expect(await read("github_failed_checks")).toMatchObject({
    _untrustedData: true,
    runs: [{ runId: "99", logs: "failure" }],
  });
  expect(run).toHaveBeenCalledWith(
    "gh",
    ["run", "view", "99", "--log-failed"],
    "/resolved",
  );
  expect(dispatch).toHaveBeenCalledWith("workspace.resolveRoot", {
    workspaceId: "w",
    threadId: "t",
  });
});
it.each([undefined, false])(
  "previews and creates PRs with draft %s",
  async (draft) => {
    const { tools, run } = agents(
      "dev",
      "dev",
      "https://github.com/a/b/pull/8",
    );
    const tool = tools.github_create_pr;
    const body = "start" + "x".repeat(600) + "end";
    const input = tool.parseInput!({
      title: "feature",
      base: "main",
      body,
      draft,
    });
    expect(tool.parseInput!({ title: "minimal" })).toMatchObject({
      draft: true,
      body: "",
    });
    const summary = await tool.confirmSummary!(input, caller);
    expect(summary?.title).toContain(draft === false ? "ready" : "draft");
    expect(summary?.title).toContain("feature");
    expect(summary?.detail).toMatch(/dev[\s\S]*main[\s\S]*start/);
    expect(summary?.detail).not.toContain("end");
    expect(await tool.handler(input, caller)).toMatchObject({ number: 8 });
    expect(run.mock.calls[2][1].includes("--draft")).toBe(draft !== false);
    expect(run.mock.calls[2][1]).toContain(body);
  },
);
it.each(["pr", "issue"])("previews and posts %s comments", async (kind) => {
  const { tools, run } = agents("url");
  const tool = tools.github_comment;
  const input = { kind, number: 3, body: "preview" + "a".repeat(600) };
  const summary = await tool.confirmSummary!(input, caller);
  expect(summary?.title).toContain(kind === "pr" ? "PR #3" : "Issue #3");
  expect(summary?.detail).toMatch(/^preview.*…$/);
  expect(run).not.toHaveBeenCalled();
  await tool.handler(input, caller);
  expect(run).toHaveBeenCalledWith(
    "gh",
    [kind, "comment", "3", "--body-file", "-"],
    "/resolved",
    input.body,
  );
});
it("rejects invalid inputs and scope overrides", async () => {
  const { tools, run } = agents();
  for (const [name, bad] of Object.entries({
    github_overview: [[], null, { worktreePath: "/other" }],
    github_pr_detail: [{ number: "3" }],
    github_issue_detail: [{ number: -1 }],
    github_failed_checks: [{ number: 1.2 }, { runId: 1 }],
    github_comment: [
      { number: 1, kind: "repo", body: "x" },
      { number: 1, kind: "pr", body: " " },
    ],
    github_create_pr: [
      { title: " " },
      { title: "t", draft: "false" },
      { title: "t", base: "\0" },
      { title: "t", body: null },
    ],
  }))
    for (const raw of bad) expect(() => tools[name].parseInput!(raw)).toThrow();
  await expect(
    tools.github_overview.handler({}, { ...caller, worktreePath: "relative" }),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
