import { it, expect, vi, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import apply, { HtmlPreview } from "./client";
import { WebPreviewPanel, normalize } from "./WebPreviewPanel";
import { formatSelection } from "./format-selection";
import type { Host, BrowserState } from "./host";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function host() {
  const ctx = {
    ui: { register: vi.fn() },
    workbench: {
      getSnapshot: () => ({
        locale: "en",
        activeWorkspaceId: "w",
        activeThreadId: "t",
      }),
    },
    inspector: {
      subscribe: vi.fn((_listener: () => void) => vi.fn()),
      getState: vi.fn<Host["inspector"]["getState"]>(() => null),
      openTab: vi.fn(),
    },
    toast: { show: vi.fn() },
    resourceUrl: (p: string) => "/host" + p,
    actions: { invoke: vi.fn().mockResolvedValue({ attached: true }) },
  } satisfies Host;
  return ctx;
}
it("registers both surfaces and opens the browser from the command", () => {
  const ctx = host();
  apply(ctx);
  const calls = ctx.ui.register.mock.calls;
  expect(calls.map(([kind, s]) => [kind, s.id])).toEqual([
    ["filePreviewer", "heph.web-preview.html"],
    ["inspectorTab", "heph.web-preview.browser"],
    ["command", "heph.web-preview.open"],
  ]);
  calls[2][1].run();
  expect(ctx.inspector.openTab).toHaveBeenCalledWith("browser");
});
it("keeps local HTML opaque across script toggles and reloads", () => {
  render(
    <HtmlPreview
      ctx={host()}
      target={{
        workspaceId: "w",
        path: "dir/test.htm",
        file: { content: "<script>example()</script>" },
      }}
    />,
  );
  const frame = () => screen.getByTitle("dir/test.htm");
  expect(frame().getAttribute("sandbox")).toBe("");
  expect(frame().getAttribute("srcdoc")).toContain("<script>");
  const old = frame();
  fireEvent.click(screen.getByLabelText("Allow scripts"));
  expect(frame()).not.toBe(old);
  expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
  fireEvent.click(screen.getByTitle("Reload"));
  expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
  fireEvent.click(screen.getByLabelText("Allow scripts"));
  expect(frame().getAttribute("sandbox")).toBe("");
});
it.each([undefined, "short"])("fetches full HTML for %s", async (content) => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, text: async () => "complete" });
  vi.stubGlobal("fetch", fetch);
  render(
    <HtmlPreview
      ctx={host()}
      target={{
        workspaceId: "w",
        path: "test.html",
        file: { content, truncated: !!content, previewUrl: "/file" },
      }}
    />,
  );
  expect((await screen.findByTitle("test.html")).getAttribute("srcdoc")).toBe(
    "complete",
  );
  expect(fetch).toHaveBeenCalledWith("/host/file", expect.anything());
});
it.each([
  "javascript:alert(1)",
  "file:///etc/passwd",
  "data:text/html,test",
  "vbscript:1",
  "ftp://host",
  "//example.com",
  "https://",
  "javascript:123",
])("rejects %s", (url) => expect(normalize(url)).toBe(""));
it("handles inspector updates, manual history and IME in web mode", () => {
  const ctx = host();
  render(
    <WebPreviewPanel
      ctx={ctx}
      params={{
        uri: "heph://url/" + encodeURIComponent("http://localhost:3001"),
      }}
    />,
  );
  const frame = () => screen.getByTitle("Web Preview") as HTMLIFrameElement;
  expect(frame().src).toBe("http://localhost:3001/");
  expect(frame().getAttribute("sandbox")).toBe(
    "allow-scripts allow-forms allow-popups",
  );
  const input = screen.getByLabelText("URL");
  fireEvent.change(input, { target: { value: "example.org" } });
  for (const key of [
    { key: "Enter", isComposing: true },
    { key: "Enter", keyCode: 229 },
    { key: "Process" },
  ])
    fireEvent.keyDown(input, key);
  expect(frame().src).toBe("http://localhost:3001/");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(frame().src).toBe("https://example.org/");
  fireEvent.click(screen.getByTitle("Back"));
  expect(frame().src).toBe("http://localhost:3001/");
  ctx.inspector.getState.mockReturnValue({
    tabId: "browser",
    params: { url: "localhost:1234" },
  });
  act(() => {
    ctx.inspector.subscribe.mock.calls[0][0]();
  });
  expect(frame().src).toBe("http://localhost:1234/");
  expect(screen.queryByTitle("Pick element")).toBeNull();
});
const selection = {
  pageUrl: "https://example.org/",
  tagName: "button",
  componentName: "Save",
  source: { file: "App.tsx", line: 24 },
  selector: "#save",
  styles: { color: "red", margin: "initial" },
  htmlPreview: "<button>\n```\n</button>",
  screenshot: new Blob(["png"]),
};
it("bounds snippets and fences embedded backticks", () => {
  const md = formatSelection(
    { ...selection, htmlPreview: selection.htmlPreview + "x".repeat(9000) },
    "",
  );
  expect(md).toContain("````html");
  expect(md).not.toContain("initial");
  expect(md.length).toBeLessThan(4500);
});
function desktop() {
  const ctx = host();
  const unsubscribe = vi.fn();
  const view = {
    navigate: vi.fn(async () => {}),
    reload: vi.fn(),
    stop: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    dispose: vi.fn(),
    setVisible: vi.fn(),
    subscribe: vi.fn((fn: (state: BrowserState) => void) => {
      fn({
        url: selection.pageUrl,
        title: "Example",
        loading: true,
        canGoBack: true,
        canGoForward: false,
      });
      return unsubscribe;
    }),
    pickElement: vi.fn(async () => selection),
  };
  const browser = {
    mount: vi.fn(async () => ({ ...view })),
    clearProfile: vi.fn(async () => {}),
    requestProfileMigration: vi.fn(async () => ({
      status: "completed" as const,
    })),
  };
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:thumb");
      static revokeObjectURL = vi.fn();
    },
  );
  const panel = render(
    <WebPreviewPanel
      ctx={{ ...ctx, desktop: { browser } }}
      params={{ url: selection.pageUrl }}
    />,
  );
  return { ctx, browser, view, panel, unsubscribe };
}
it("switches profiles, migrates cookies and disposes every subscription", async () => {
  const { ctx, browser, view, panel, unsubscribe } = desktop();
  await waitFor(() =>
    expect(view.navigate).toHaveBeenCalledWith(selection.pageUrl),
  );
  expect(browser.mount).toHaveBeenCalledWith(expect.any(HTMLElement), {
    profileId: "default",
    persistent: true,
    userAgentMode: "chromium",
  });
  expect((screen.getByTitle("Back") as HTMLButtonElement).disabled).toBe(false);
  for (const value of ["work", "ephemeral"]) {
    fireEvent.change(screen.getByLabelText("Profile"), { target: { value } });
    await waitFor(() =>
      expect(browser.mount).toHaveBeenCalledWith(expect.anything(), {
        profileId: value,
        persistent: value === "work",
        userAgentMode: "chromium",
      }),
    );
    fireEvent.click(screen.getByTitle("Import cookies…"));
    expect(browser.requestProfileMigration).toHaveBeenCalledWith(value, {
      siteHost: "example.org",
    });
    fireEvent.click(screen.getByTitle("Clear cookies"));
    expect(browser.clearProfile).toHaveBeenCalledWith(value);
  }
  await waitFor(() =>
    expect(ctx.toast.show).toHaveBeenCalledWith({ title: "Cookies imported" }),
  );
  panel.unmount();
  expect(view.dispose).toHaveBeenCalledTimes(3);
  expect(unsubscribe).toHaveBeenCalledTimes(3);
  expect(view.setVisible).toHaveBeenLastCalledWith(false);
});
it.each(["attach", "missing", "refused"])(
  "reviews and routes selection for %s",
  async (mode) => {
    const { ctx, view } = desktop();
    if (mode === "missing")
      ctx.actions.invoke
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ inserted: true });
    if (mode === "refused")
      ctx.actions.invoke.mockResolvedValueOnce({ attached: false });
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    fireEvent.click(screen.getByTitle("Pick element"));
    expect(await screen.findByText("<Save>")).toBeTruthy();
    expect(screen.getByText("App.tsx:24")).toBeTruthy();
    expect(
      (await screen.findByAltText("Picked element")).getAttribute("src"),
    ).toBe("blob:thumb");
    const note = screen.getByPlaceholderText("Describe the change you want…");
    fireEvent.change(note, { target: { value: "修改" } });
    fireEvent.keyDown(note, { key: "Enter", isComposing: true });
    expect(ctx.actions.invoke).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByText("Attach to chat"));
    });
    const [name, payload] = ctx.actions.invoke.mock.calls[0];
    expect(name).toBe("composer.attachContext");
    expect(payload.target).toEqual({ workspaceId: "w", threadId: "t" });
    expect(payload.files[0]).toBeInstanceOf(File);
    expect(payload.files[0].name).toBe("picked-element.png");
    expect(payload.files[0].type).toBe("image/png");
    for (const s of [
      "<Save>",
      "App.tsx:24",
      "#save",
      "color: red",
      "修改",
      selection.pageUrl,
    ])
      expect(payload.text).toContain(s);
    if (mode === "missing")
      expect(ctx.actions.invoke).toHaveBeenCalledWith("composer.insertText", {
        text: payload.text,
      });
    else expect(ctx.actions.invoke).toHaveBeenCalledTimes(1);
    if (mode === "refused") fireEvent.click(screen.getByText("Dismiss"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:thumb");
  },
);
it("hides the native view for an overlapping dialog and restores it on close", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 250),
  );
  const { view, panel } = desktop();
  await waitFor(() => expect(view.setVisible).toHaveBeenLastCalledWith(true));
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  try {
    await waitFor(() =>
      expect(view.setVisible).toHaveBeenLastCalledWith(false),
    );
  } finally {
    dialog.remove();
  }
  await waitFor(() => expect(view.setVisible).toHaveBeenLastCalledWith(true));
  panel.unmount();
  expect(view.setVisible).toHaveBeenLastCalledWith(false);
});
it("reads both SDK labels from the current locale", () => {
  const ctx = host();
  apply(ctx);
  const labels = () =>
    ctx.ui.register.mock.calls.slice(1).map(([, spec]) => spec.getLabel());
  expect(labels()).toEqual(["Web Preview", "Open Web Preview…"]);
  const snapshot = ctx.workbench.getSnapshot();
  ctx.workbench.getSnapshot = () => ({ ...snapshot, locale: "zh-CN" });
  expect(labels()).toEqual(["网页预览", "打开网页预览…"]);
});
it("blocks the workbench origin with a localized hint", () => {
  const ctx = host();
  const snapshot = ctx.workbench.getSnapshot();
  ctx.workbench.getSnapshot = () => ({ ...snapshot, locale: "zh-CN" });
  const url = location.origin + "/api/example?x=1";
  expect(normalize(url)).toBe("");
  render(<WebPreviewPanel ctx={ctx} params={{ url }} />);
  expect(document.querySelector("iframe")).toBeNull();
  expect(ctx.toast.show).toHaveBeenCalledWith({
    title: "工作台无法预览与自身同源的网址",
  });
});
it.each([
  "workspace",
  "thread",
  "missing",
  "undefined",
  "refusal",
  "during fallback",
])("keeps selection on %s", async (mode) => {
  const { ctx, view } = desktop();
  const snapshot = ctx.workbench.getSnapshot();
  ctx.workbench.getSnapshot = () => snapshot;
  if (mode === "missing") snapshot.activeThreadId = "";
  await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
  fireEvent.click(screen.getByTitle("Pick element"));
  await screen.findByText("<Save>");
  if (mode === "workspace") snapshot.activeWorkspaceId = "other";
  if (mode === "thread") snapshot.activeThreadId = "other";
  ctx.actions.invoke
    .mockImplementationOnce(async () => {
      if (mode === "during fallback") snapshot.activeThreadId = "other";
    })
    .mockResolvedValueOnce(
      mode === "refusal" ? { inserted: false } : undefined,
    );
  fireEvent.click(screen.getByText("Attach to chat"));
  await waitFor(() => expect(ctx.toast.show).toHaveBeenCalled());
  expect(ctx.actions.invoke).toHaveBeenCalledTimes(
    mode === "during fallback"
      ? 1
      : ["undefined", "refusal"].includes(mode)
        ? 2
        : 0,
  );
  expect(screen.getByText("Dismiss")).toBeTruthy();
});
