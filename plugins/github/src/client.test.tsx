import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import type {
  HephClientContext,
  UiSlotRegistry,
} from "@heph/plugin-sdk/client";
import apply from "./client";
import { GitHubPanel } from "./GitHubPanel";
afterEach(cleanup);
const target = { workspaceId: "w", threadId: "t", worktreePath: "/repo" };
const check = { name: "build", conclusion: "FAILURE", runId: "23" };
const pr = {
  number: 2,
  title: "Refactor",
  headRefName: "dev",
  checks: [check, { ...check, name: "lint" }],
  state: "OPEN",
  url: "https://github.com/a/b/pull/2",
  reviews: [{ body: "review" }],
  reviewComments: [{ path: "index.ts", line: 5, body: "inline" }],
  comments: [{ body: "conversation" }],
};
const issue = {
  title: "Crash",
  number: 7,
  body: "steps",
  url: "https://github.com/a/b/issues/7",
  labels: [{ name: "bug" }],
  assignees: [],
  comments: [{ body: "repro" }],
};
const ready = {
  status: "ready",
  repo: { nameWithOwner: "a/b" },
  branch: "dev",
  linkedPr: pr,
  prs: [pr],
  issues: [issue],
};
function setup(data: unknown = ready, zh = false) {
  const invoke = vi.fn(async () => ({ attached: true }));
  const call = vi.fn(async (method: string) => {
    switch (method) {
      case "github.issueDetail":
        return issue;
      case "github.prDetail":
        return pr;
      case "github.failedCheckLogs":
        return { logs: "failure output" };
      case "github.createPr":
        return { number: 2 };
    }
  });
  const ctx = {
    actions: { invoke },
    rpc: { call },
  } as unknown as HephClientContext;
  render(
    <GitHubPanel
      target={target}
      zh={zh}
      ctx={ctx}
      load={vi.fn().mockResolvedValue(data)}
    />,
  );
  return { call, invoke };
}
const click = async (text: string | RegExp) =>
  fireEvent.click(await screen.findByText(text));
it("renders setup guidance in Chinese", async () => {
  setup({ status: "unauthenticated" }, true);
  await screen.findByText("gh auth login");
  screen.getByText(/请运行/);
});
it("pins once and attaches failed runs and comments as separate drafts", async () => {
  const { invoke, call } = setup();
  await screen.findByText("Current branch PR");
  expect(screen.getAllByText(/Refactor/)).toHaveLength(1);
  await click(/Refactor/);
  await click("Fix failing checks");
  await screen.findByText("Attached to chat");
  expect(
    call.mock.calls.filter(([name]) => name === "github.failedCheckLogs"),
  ).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith(
    "composer.attachContext",
    expect.objectContaining({
      target: { workspaceId: "w", threadId: "t" },
      kind: "generic",
      submit: false,
      title: "Fix CI: PR #2",
      text: expect.stringContaining("failure output"),
    }),
  );
  await click("Address comments");
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "composer.attachContext",
      expect.objectContaining({
        text: expect.stringMatching(
          /review[\s\S]*index.ts:5[\s\S]*inline[\s\S]*conversation/,
        ),
      }),
    ),
  );
});
it("filters issues, attaches discussion, adds backlog tasks and handles disabled Tasks", async () => {
  const { invoke, call } = setup();
  await click("Issues");
  const search = screen.getByPlaceholderText("Filter issues");
  fireEvent.change(search, { target: { value: "no" } });
  expect(screen.queryByText(/Crash/)).toBeNull();
  fireEvent.change(search, { target: { value: "bug" } });
  await click(/Crash/);
  await click("Send to chat");
  await screen.findByText("Attached to chat");
  expect(invoke).toHaveBeenCalledWith(
    "composer.attachContext",
    expect.objectContaining({ text: expect.stringContaining("repro") }),
  );
  await click("Add to backlog");
  await screen.findByText("Task added");
  expect(call).toHaveBeenCalledWith(
    "todos.create",
    expect.objectContaining({
      workspaceId: "w",
      status: "backlog",
      isolation: "worktree",
      prompt: expect.stringContaining("steps"),
    }),
  );
  call.mockRejectedValueOnce(Error("disabled"));
  await click("Add to backlog");
  await screen.findByText(/Check the Tasks plugin/);
});
it("guards IME submission and preserves composed title", async () => {
  const { call } = setup({ ...ready, linkedPr: undefined });
  await click(/Create PR/);
  const title = screen.getByPlaceholderText("Title");
  fireEvent.compositionStart(title);
  fireEvent.change(title, { target: { value: "修复" } });
  expect(fireEvent.keyDown(title, { key: "Enter", isComposing: true })).toBe(
    false,
  );
  fireEvent.submit(title.closest("form")!);
  expect(call).not.toHaveBeenCalled();
  fireEvent.compositionEnd(title);
  await click("Create PR");
  await screen.findByText("Created PR #2");
  expect(call).toHaveBeenCalledWith(
    "github.createPr",
    expect.objectContaining({ title: "修复" }),
  );
});
it("registers slots, tracks branch failures, and toggles the inspector", async () => {
  const slots = {} as Pick<
    UiSlotRegistry,
    "inspectorTab" | "command" | "rightEdgeAction"
  >;
  const snapshot = { activeWorkspaceId: "w", locale: "zh-CN" };
  const inspector = { getState: vi.fn(), openTab: vi.fn(), close: vi.fn() };
  apply({
    ui: {
      register: (k: string, s: unknown) => Object.assign(slots, { [k]: s }),
    },
    workbench: { getSnapshot: () => snapshot, subscribe: vi.fn() },
    rpc: { call: vi.fn().mockResolvedValue(ready) },
    inspector,
  } as unknown as HephClientContext);
  await Promise.resolve();
  expect(slots.inspectorTab.hasDot?.(snapshot as never)).toBe(true);
  expect(slots.command.label).toBe("打开 GitHub PR 与 Issue");
  slots.command.run();
  expect(inspector.openTab).toHaveBeenCalledWith("github");
  inspector.getState.mockReturnValue({ tabId: "heph.github.panel" });
  slots.rightEdgeAction.onClick();
  expect(inspector.close).toHaveBeenCalled();
});

it("expands a failed check and reuses its log in the draft", async () => {
  const { call } = setup();
  await click(/Refactor/);
  const controls = await screen.findAllByText("Failed logs");
  fireEvent.click(controls[0]);
  await screen.findByText("failure output");
  await click("Fix failing checks");
  await screen.findByText("Attached to chat");
  expect(
    call.mock.calls.filter(([method]) => method === "github.failedCheckLogs"),
  ).toHaveLength(1);
});

it("names the backlog and Tasks plugin in Chinese", async () => {
  const { call } = setup(ready, true);
  await click("议题");
  await click(/Crash/);
  await click("加入待办");
  await screen.findByText("已添加任务");
  call.mockRejectedValueOnce(Error("disabled"));
  await click("加入待办");
  await screen.findByText(/任务看板插件（heph\.todos）/);
});
