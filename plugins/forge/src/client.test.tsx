import { it, expect, vi, afterEach } from "vitest";
import {
  fireEvent,
  render,
  screen,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { Panel } from "./client";
import { Settings } from "./settings";
import type { Context } from "../../../tools/plugin-ui";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const scope = { workspaceId: "w", threadId: "thread" };
function fixture(has = true) {
  return {
    nav: { openSettings: vi.fn() },
    resourceUrl: (s: string) => s,
    workbench: { getSnapshot: () => ({ locale: "en" }) },
    rpc: {
      call: vi.fn(async (method: string) =>
        method === "forge.sync"
          ? {
              target: {
                provider: "overleaf",
                host: "git.overleaf.com",
                repo: "abc",
                branch: "trunk",
                sha: "abc",
                url: "https://git.overleaf.com/abc",
              },
              remoteName: "origin",
              upstream: "origin/trunk",
              ahead: 0,
              behind: 2,
              changed: ["paper.tex"],
              pdfs: ["paper.pdf"],
            }
          : method === "forge.accounts"
            ? { accounts: [], bindings: [] }
            : method === "worktree.remotes"
              ? []
              : { ok: true, ticket: "from-daemon" },
      ),
    },
    actions: { hasAction: () => has, invokeActionResult: vi.fn() },
    inspector: { openResource: vi.fn(), openTab: vi.fn() },
  } as unknown as Context;
}
it.each([true, false])(
  "links the tracking branch, PDF and optional build (%s)",
  async (has) => {
    const ctx = fixture(has);
    render(<Panel ctx={ctx} scope={scope} />);
    await screen.findByText(/origin\/trunk/);
    expect(screen.getByText("git.overleaf.com/abc")).toBeTruthy();
    expect(!!screen.queryByText("Build PDF")).toBe(has);
    fireEvent.click(screen.getByText(/Preview PDF/));
    expect(ctx.inspector.openResource).toHaveBeenCalledWith(
      "heph://file/paper.pdf?workspaceId=w&threadId=thread",
    );
    fireEvent.click(screen.getByText("Pull"));
    expect(ctx.rpc.call).toHaveBeenCalledWith("worktree.pull", {
      ...scope,
      remote: "origin",
      expectedRemote: "origin",
      expectedBranch: "trunk",
      expectedHead: "abc",
      branch: "trunk",
      strategy: "ff-only",
    });
  },
);
it("keeps passwords out of RPC and guards composition", async () => {
  const ctx = fixture(),
    post = vi.fn(async () => ({ ok: true })),
    key = vi.fn();
  vi.stubGlobal("fetch", post);
  render(
    <div onKeyDown={key}>
      <Settings ctx={ctx} scope={scope} />
    </div>,
  );
  fireEvent.click(screen.getByText("Add account"));
  for (const [label, value] of [
    ["Label", "work"],
    ["Username", "me"],
    ["Token or password", "secret-123"],
  ]) {
    const field = screen.getByPlaceholderText(label);
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    fireEvent.keyDown(field, { key: "Process" });
    fireEvent.change(field, { target: { value } });
  }
  expect(key).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      "/plugins/heph.forge/accounts/from-daemon/secret",
      expect.objectContaining({ method: "POST", body: "secret-123" }),
    ),
  );
  expect(JSON.stringify(vi.mocked(ctx.rpc.call).mock.calls)).not.toContain(
    "secret-123",
  );
});
it("normalizes an Overleaf web URL before cloning and binds the registered workspace", async () => {
  const ctx = fixture();
  vi.mocked(ctx.rpc.call).mockImplementation(async (m) => {
    if (m === "forge.accounts")
      return {
        accounts: [
          {
            id: "account",
            provider: "overleaf",
            host: "git.overleaf.com",
            serverUrl: "https://git.overleaf.com",
            label: "Author",
          },
        ],
        bindings: [],
      };
    if (m === "worktree.clone") return { workspace: { id: "new" } };
    return [];
  });
  ctx.actions.invoke = vi.fn();
  render(<Settings ctx={ctx} scope={scope} />);
  await screen.findByText("Test connection");
  fireEvent.click(screen.getByText(/Clone repository/));
  fireEvent.change(screen.getByPlaceholderText(/HTTPS repository/), {
    target: { value: "https://overleaf.com/project/id" },
  });
  fireEvent.change(screen.getByPlaceholderText(/Absolute/), {
    target: { value: "/tmp/paper" },
  });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Clone" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByText("Clone"));
  await waitFor(() =>
    expect(ctx.rpc.call).toHaveBeenCalledWith("forge.bind", {
      remoteIdentity: "https://git.overleaf.com/id",
      accountId: "account",
      remoteName: "origin",
      workspaceId: "new",
    }),
  );
  expect(ctx.rpc.call).toHaveBeenCalledWith("worktree.clone", {
    url: "https://git.overleaf.com/id",
    accountId: "account",
    workspaceName: "paper",
    destination: "/tmp/paper",
  });
});
it("opens account settings through navigation and offers cloning without a workspace", async () => {
  const ctx = fixture();
  render(<Panel ctx={ctx} scope={{ workspaceId: "" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Manage accounts" }));
  expect(ctx.nav.openSettings).toHaveBeenCalledWith("heph.forge");
  expect(screen.queryByText("Add account")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Clone repository/ }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
});
it("pins Push to the reviewed checkout and refreshes overview with the new key", async () => {
  const ctx = fixture();
  let head = "a";
  const keys: string[] = [];
  vi.mocked(ctx.rpc.call).mockImplementation(async (m, raw) => {
    const p = raw as Record<string, unknown>;
    if (m === "forge.sync")
      return {
        key: head,
        remoteName: "origin",
        target: {
          branch: "topic",
          sha: head,
          provider: "github",
          url: "https://github.com/a/b",
        },
        upstream: "origin/topic",
      };
    if (m === "forge.overview") {
      keys.push(String(p.key));
      return { key: p.key, changes: [], issues: [], capabilities: {} };
    }
    if (m === "worktree.push") return { ok: false, code: "STALE_REVIEW" };
  });
  render(<Panel ctx={ctx} scope={scope} />);
  await screen.findByText(/Create PR/);
  fireEvent.click(screen.getByText("Push"));
  await screen.findByText(/STALE_REVIEW/);
  expect(ctx.rpc.call).toHaveBeenCalledWith(
    "worktree.push",
    expect.objectContaining({
      expectedBranch: "topic",
      expectedHead: "a",
      expectedRemote: "origin",
    }),
  );
  head = "b";
  fireEvent.click(screen.getByLabelText("Refresh"));
  await waitFor(() => expect(keys).toEqual(["a", "b"]));
});
it.each([
  "AUTH_INVALID",
  "TIMEOUT",
  "UNKNOWN_REMOTE",
  "ACCOUNT_AMBIGUOUS",
  "NON_FAST_FORWARD",
  "CANCELLED",
])("routes %s to specific guidance", async (code) => {
  const ctx = fixture();
  const rpc = vi.mocked(ctx.rpc.call);
  const initial = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (m, p) =>
    m === "worktree.push" ? { ok: false, code } : initial(m, p),
  );
  render(<Panel ctx={ctx} scope={scope} />);
  fireEvent.click(await screen.findByText("Push"));
  await screen.findByText(new RegExp(code));
  expect(screen.queryByText(/merge conflicts/i)).toBeNull();
});
it("keeps comment and creation drafts isolated", async () => {
  const ctx = fixture();
  const item = {
    title: "Open request",
    number: 1,
    body: "original",
    status: "open",
  };
  vi.mocked(ctx.rpc.call).mockImplementation(async (m) => {
    if (m === "forge.sync")
      return {
        key: "key",
        target: { provider: "github", url: "https://github.com/a/b" },
        upstream: "",
      };
    if (m === "forge.overview")
      return { key: "key", changes: [item], issues: [], capabilities: {} };
    return item;
  });
  render(<Panel ctx={ctx} scope={scope} />);
  fireEvent.click(await screen.findByText(/Open request/));
  fireEvent.change(await screen.findByLabelText("Description or comment"), {
    target: { value: "private draft" },
  });
  fireEvent.click(screen.getByText("Create PR"));
  expect(
    (
      (await screen.findByLabelText(
        "Description or comment",
      )) as HTMLTextAreaElement
    ).value,
  ).toBe("");
  expect(screen.queryByText("Comment")).toBeNull();
});
