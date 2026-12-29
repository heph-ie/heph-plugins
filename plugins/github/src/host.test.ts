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
    worktreePath: "/resolved",
    runId: 1,
  });
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1]).toContain("/resolved");
  for (const worktreePath of ["/work", "/resolved/../other", "/resolved/sub"]) {
    await expect(
      handlers["github.overview"]({ ...target, worktreePath }),
    ).rejects.toThrow(/does not match/);
  }
  expect(run).toHaveBeenCalledTimes(2);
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
const repo = JSON.stringify({
  nameWithOwner: "a/b",
  defaultBranchRef: { name: "main" },
});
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
      { ...caller, worktreePath: "/resolved" },
    ),
  ).toMatchObject({
    _untrustedData: true,
    branch: "dev",
    linkedPr: { checks: [{ conclusion: "SUCCESS" }] },
    issues: [{ number: 3 }],
  });
  expect(dispatch).toHaveBeenCalled();
  expect(run.mock.calls.every((c) => c[2] === "/resolved")).toBe(true);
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
      repo,
      "dev",
      "abc",
      repo,
      "dev",
      "abc",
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
    expect(run.mock.calls[6][1].includes("--draft")).toBe(draft !== false);
    expect(run.mock.calls[6][1]).toContain(body);
  },
);
it.each(["pr", "issue"])("previews and posts %s comments", async (kind) => {
  const { tools, run } = agents(repo, repo, "url");
  const tool = tools.github_comment;
  const input = { kind, number: 3, body: "preview" + "a".repeat(600) };
  const summary = await tool.confirmSummary!(input, caller);
  expect(summary?.title).toContain(kind === "pr" ? "PR #3" : "Issue #3");
  expect(summary?.detail).toMatch(/^preview.*…$/);
  expect(run).toHaveBeenCalledTimes(1);
  await tool.handler(input, caller);
  expect(run).toHaveBeenCalledWith(
    "gh",
    [kind, "comment", "3", "--body-file", "-", "--repo", "a/b"],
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

it.each([
  ["other", "abc"],
  ["dev", "def"],
])("rejects stale approval on %s at %s", async (branch, sha) => {
  const { tools, run } = agents(repo, "dev", "abc", repo, branch, sha);
  const action = await tools.github_create_pr.prepare!(
    { title: "feature" },
    caller,
  );
  expect(action.confirm?.detail).toMatch(
    /a\/b.*\nHead: dev \(abc\)\nBase: main/,
  );
  await expect(action.execute()).rejects.toThrow(/Stale approval/);
  expect(run.mock.calls.some(([, args]) => args.includes("create"))).toBe(
    false,
  );
});
it("pins the reviewed default base and repository", async () => {
  const { tools, run } = agents(
    repo,
    "dev",
    "abc",
    repo.replace("main", "next"),
    "dev",
    "abc",
    "https://github.com/a/b/pull/8",
  );
  const action = await tools.github_create_pr.prepare!(
    { title: "feature" },
    caller,
  );
  await action.execute();
  expect(run.mock.calls.at(-1)?.[1]).toEqual([
    "pr",
    "create",
    "--repo",
    "a/b",
    "--head",
    "dev",
    "--title",
    "feature",
    "--body",
    "",
    "--base",
    "main",
    "--draft",
  ]);
});
it("binds comment input and rejects a changed repository", async () => {
  const { tools, run } = agents(
    repo,
    repo,
    "url",
    repo,
    repo.replace("a/b", "c/d"),
  );
  const tool = tools.github_comment;
  const input = { kind: "issue", number: 4, body: "reviewed" };
  const action = await tool.prepare!(input, caller);
  Object.assign(input, { kind: "pr", number: 7, body: "changed" });
  await action.execute();
  expect(run.mock.calls[2]).toEqual([
    "gh",
    ["issue", "comment", "4", "--body-file", "-", "--repo", "a/b"],
    "/resolved",
    "reviewed",
  ]);
  const stale = await tool.prepare!(input, caller);
  await expect(stale.execute()).rejects.toThrow(/Stale approval/);
  expect(run).toHaveBeenCalledTimes(5);
});

it("checks the approved SHA on legacy confirmation and handler calls", async () => {
  const { tools, run } = agents(repo, "dev", "abc", repo, "dev", "def");
  const input = { title: "feature" };
  await tools.github_create_pr.confirmSummary!(input, caller);
  await expect(tools.github_create_pr.handler(input, caller)).rejects.toThrow(
    /Stale approval/,
  );
  expect(run).toHaveBeenCalledTimes(6);
});
