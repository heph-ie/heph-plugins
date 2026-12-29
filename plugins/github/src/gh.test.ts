import { expect, it, vi } from "vitest";
import { github, type Runner } from "./gh";
const pr = {
  number: 5,
  headRefName: "dev",
  statusCheckRollup: [
    {
      name: "test",
      conclusion: "FAILURE",
      detailsUrl: "https://github.com/o/r/actions/runs/123/job/42",
    },
    { context: "legacy", state: "SUCCESS" },
  ],
};
function setup(...responses: unknown[]) {
  const run = vi.fn<Runner>(async () => {
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return typeof r === "string" ? r : JSON.stringify(r);
  });
  return { run, api: github("/repo", run) };
}
it("distinguishes setup failures", async () => {
  const fail = Error();
  expect(
    await setup(Object.assign(Error(), { code: "ENOENT" })).api.overview(),
  ).toEqual({ status: "missing_cli" });
  expect(await setup(fail).api.overview()).toEqual({
    status: "unauthenticated",
  });
  expect(await setup("", fail).api.overview()).toEqual({
    status: "not_github_repo",
  });
});
it("finds branch PR beyond the open list", async () => {
  const { api, run } = setup(
    "",
    { nameWithOwner: "o/r" },
    "dev\n",
    [],
    [{ number: 1 }],
    [pr],
  );
  expect(await api.overview()).toMatchObject({
    status: "ready",
    branch: "dev",
    linkedPr: { number: 5 },
    issues: [{ number: 1 }],
  });
  for (const n of [3, 4]) expect(run.mock.calls[n][1]).toContain("30");
  expect(run.mock.calls[5][1]).toContain("dev");
});
it("normalizes checks and paged inline comments", async () => {
  const { api } = setup({ ...pr, comments: [], reviews: [], body: "body" }, [
    [],
    [{ user: { login: "a" }, line: 2, body: "change" }],
  ]);
  expect(await api.prDetail(5)).toMatchObject({
    body: "body",
    checks: [{ runId: "123" }, { name: "legacy", conclusion: "SUCCESS" }],
    reviewComments: [{ author: { login: "a" }, line: 2 }],
  });
});
it("keeps a valid UTF-8 tail and rejects malformed ids before execution", async () => {
  const { api, run } = setup("中".repeat(9000) + "!");
  for (const id of ["--help", "12\n", "0", "1.5", "1;id", "1e5", -1, Infinity])
    await expect(api.failedCheckLogs(id)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  const { logs, truncated } = await api.failedCheckLogs("123");
  expect(truncated).toBe(true);
  expect(logs).toBe("中".repeat(8191) + "!");
  expect(run).toHaveBeenCalledWith(
    "gh",
    ["run", "view", "123", "--log-failed"],
    "/repo",
  );
});
it("passes literal PR fields and explicit head", async () => {
  const { api, run } = setup("dev", "https://github.com/o/r/pull/77\n");
  expect(
    await api.createPr({
      title: "$(echo hi)",
      body: "--help",
      base: "release",
      draft: true,
    }),
  ).toEqual({ url: "https://github.com/o/r/pull/77", number: 77 });
  expect(run.mock.calls[1][1]).toEqual([
    "pr",
    "create",
    "--head",
    "dev",
    "--title",
    "$(echo hi)",
    "--body",
    "--help",
    "--base",
    "release",
    "--draft",
  ]);
  await expect(
    setup("dev", Error("push first")).api.createPr({ title: "a", body: "" }),
  ).rejects.toThrow("push first");
});
it("requests issue details", async () => {
  const { api, run } = setup({ body: "issue", comments: [] });
  expect(await api.issueDetail(7)).toMatchObject({ body: "issue" });
  expect(run.mock.calls[0][1]).toEqual([
    "issue",
    "view",
    "7",
    "--json",
    expect.stringContaining("labels,assignees,comments"),
  ]);
});

vi.mock("node:child_process", () => {
  const execFile = vi.fn();
  return { default: { execFile }, execFile };
});
it("runs the CLI without a shell and caps time and output", async () => {
  const { execFile } = await import("node:child_process");
  vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
    const done = args[3] as (error: null, out: string, err: string) => void;
    done(null, "tail", "");
    return {} as ReturnType<typeof execFile>;
  });
  expect(await github("/repo").failedCheckLogs(8)).toEqual({
    logs: "tail",
    truncated: false,
  });
  expect(execFile).toHaveBeenCalledWith(
    "gh",
    ["run", "view", "8", "--log-failed"],
    expect.objectContaining({
      cwd: "/repo",
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    }),
    expect.any(Function),
  );
  expect(vi.mocked(execFile).mock.calls[0].at(2)).not.toHaveProperty(
    "shell",
    true,
  );
});

it.each(["pr", "issue"] as const)(
  "sends %s comment verbatim over stdin",
  async (kind) => {
    const { api, run } = setup("https://example.test/comment\n");
    const body = "--help\n$(touch file) ' \" ;";
    expect(await api.comment({ kind, number: 7, body })).toEqual({
      url: "https://example.test/comment",
    });
    expect(run).toHaveBeenCalledWith(
      "gh",
      [kind, "comment", "7", "--body-file", "-"],
      "/repo",
      body,
    );
  },
);
it("rejects malformed comments before running gh", async () => {
  const { api, run } = setup();
  for (const input of [
    { body: " " },
    { body: "a\0b" },
    ...[0, -1, 1.2, NaN, 2 ** 53].map((number) => ({ number })),
  ]) {
    await expect(
      api.comment({ kind: "issue", number: 1, body: "ok", ...input }),
    ).rejects.toThrow();
  }
  expect(run).not.toHaveBeenCalled();
});
it("bounds log tails across distinct failed runs and skips passing checks", async () => {
  const statusCheckRollup = [0, 1, 1, 2, 3, 4].map((n) => ({
    conclusion: n ? "FAILURE" : "SUCCESS",
    detailsUrl: "https://github.com/o/r/actions/runs/" + (10 + n),
  }));
  const { api, run } = setup(
    { statusCheckRollup },
    "a".repeat(30000),
    "two",
    "three",
  );
  const result = await api.failedChecks(5);
  expect(result.runs.map((r) => r.runId)).toEqual(["11", "12", "13"]);
  expect(result.runs[0].logs.length).toBe(24576);
  expect(result.runs[0].truncated).toBe(true);
  expect(result.omittedRuns).toBe(1);
  expect(run).toHaveBeenCalledTimes(4);
});
