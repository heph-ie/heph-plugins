/// <reference types="vitest/jsdom" />
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { BridgeState, BridgeResponse } from "./bridge";
import apply, { HtmlPreview } from "./client";
import { WebPreviewPanel, normalize } from "./WebPreviewPanel";
import { formatSelection } from "./format-selection";
import type { Host, BrowserState, ElementSelection } from "./host";

beforeEach(() => {
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function host() {
  const ctx = {
    ui: { register: vi.fn() },
    workbench: {
      subscribe: vi.fn((_listener: () => void) => vi.fn()),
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
  expect(calls[1][1].customHeader).toBeUndefined();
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
  fireEvent.click(screen.getByText("Scripts"));
  expect(frame()).not.toBe(old);
  expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
  fireEvent.click(screen.getByTitle("Reload"));
  expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
  fireEvent.click(screen.getByText("Scripts"));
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
  const { text: md } = formatSelection(
    { ...selection, htmlPreview: selection.htmlPreview + "x".repeat(9000) },
    "",
  );
  expect(md).toContain("````html");
  expect(md).not.toContain("initial");
  expect(md.length).toBeLessThan(4500);
});
function desktop(empty = false, ws?: Host["ws"]) {
  const ctx = host();
  const { subscribe } = ctx.workbench;
  const unsubscribe = vi.fn();
  const view = {
    consoleMessages: vi.fn(),
    snapshot: vi.fn(async () => ({
      generation: "g",
      tree: "hello",
      title: "",
      url: selection.pageUrl,
      truncated: false,
    })),
    click: vi.fn(async () => ({ ok: false, error: "browser_stale_ref" })),
    navigate: vi.fn(async () => {}),
    reload: vi.fn(),
    stop: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    dispose: vi.fn(),
    setVisible: vi.fn(),
    subscribe: vi.fn((fn: (state: BrowserState) => void) => {
      fn({
        url: empty ? "" : selection.pageUrl,
        title: "Example",
        loading: true,
        canGoBack: true,
        canGoForward: false,
      });
      return unsubscribe;
    }),
    cancelPickElement: vi.fn(),
    pickElement: vi.fn(async (): Promise<ElementSelection | null> => selection),
  };
  const browser = {
    mount: vi.fn(async () => ({ ...view })),
    clearProfile: vi.fn(async () => {}),
  };
  const panel = render(
    <WebPreviewPanel
      ctx={{
        ...ctx,
        ws,
        desktop: { browser },
      }}
      params={empty ? undefined : { url: selection.pageUrl }}
    />,
  );
  return { ctx, browser, view, panel, unsubscribe, subscribe };
}
it("switches profiles, clears cookies and disposes every subscription", async () => {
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
  expect(document.querySelector("select")).toBeNull();
  for (const value of ["work", "ephemeral"]) {
    fireEvent.click(screen.getByTitle("More"));
    expect(screen.queryByTitle(/Import/)).toBeNull();
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
    fireEvent.click(screen.getByText(value === "work" ? "Work" : "Ephemeral"));
    await waitFor(() =>
      expect(browser.mount).toHaveBeenCalledWith(expect.anything(), {
        profileId: value,
        persistent: value === "work",
        userAgentMode: "chromium",
      }),
    );
    fireEvent.click(screen.getByTitle("More"));
    fireEvent.click(screen.getByText("Clear cookies"));
    expect(browser.clearProfile).toHaveBeenCalledWith(value);
  }
  await waitFor(() =>
    expect(ctx.toast.show).toHaveBeenCalledWith({ title: "Cookies cleared" }),
  );
  panel.unmount();
  expect(view.dispose).toHaveBeenCalledTimes(3);
  expect(unsubscribe).toHaveBeenCalledTimes(3);
  expect(view.setVisible).toHaveBeenLastCalledWith(false);
});
it.each(["attach", "missing", "refused"])(
  "directly routes selection for %s",
  async (mode) => {
    const { ctx, view } = desktop();
    if (mode === "missing")
      ctx.actions.invoke
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ inserted: true });
    if (mode === "refused")
      ctx.actions.invoke.mockResolvedValueOnce({ attached: false });
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    view.pickElement.mockResolvedValue({
      ...selection,
      action: "attach",
      comment: " 修改 ",
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle("Pick element"));
    });
    const [name, payload] = ctx.actions.invoke.mock.calls[0];
    expect(name).toBe("composer.attachContext");
    expect(payload.target).toEqual({ workspaceId: "w", threadId: "t" });
    expect(payload.note).toBe("修改");
    expect(payload.text).toMatch(/^修改\n\n## Picked element\n\nPage: /);
    expect(payload.files[0]).toBeInstanceOf(File);
    expect(payload.files[0].name).toBe("picked-element.png");
    expect(payload.files[0].type).toBe("image/png");
    for (const s of [
      "<Save>",
      "App.tsx:24",
      "#save",
      "color: red",
      "<button>",
      selection.pageUrl,
    ])
      expect(payload.text).toContain(s);
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(1);
    expect(payload).toMatchObject({
      title: "<Save>",
      subtitle: "App.tsx:24",
      kind: "element",
      submit: false,
    });
    expect(ctx.toast.show).toHaveBeenCalledWith({
      title:
        mode !== "attach" ? "Could not attach to chat" : "Attached to chat",
    });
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
it.each(["workspace", "thread", "during attachment"])(
  "discards stale %s results without toasts",
  async (mode) => {
    const { ctx, view } = desktop();
    const snapshot = ctx.workbench.getSnapshot();
    ctx.workbench.getSnapshot = () => snapshot;
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    ctx.actions.invoke.mockImplementationOnce(async () => {
      snapshot.activeThreadId = "other";
      return { attached: true };
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle("Pick element"));
      if (mode === "workspace") snapshot.activeWorkspaceId = "other";
      if (mode === "thread") snapshot.activeThreadId = "other";
    });
    expect(ctx.toast.show).not.toHaveBeenCalled();
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(
      mode === "during attachment" ? 1 : 0,
    );
  },
);
it.each([{ requestId: "late" }, { navigationGeneration: 3 }])(
  "ignores stale picker metadata %j",
  async (metadata) => {
    const { ctx, view } = desktop();
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    act(() =>
      view.subscribe.mock.calls[0][0]({
        navigationGeneration: 4,
        url: selection.pageUrl,
        title: "",
        loading: false,
        canGoBack: false,
        canGoForward: false,
      }),
    );
    view.pickElement.mockResolvedValue({ ...selection, ...metadata });
    await act(async () => {
      fireEvent.click(screen.getByTitle("Pick element"));
    });
    expect(view.pickElement).toHaveBeenCalledWith(
      expect.objectContaining({ navigationGeneration: 4 }),
    );
    expect(ctx.actions.invoke).not.toHaveBeenCalled();
    expect(ctx.toast.show).not.toHaveBeenCalled();
  },
);
const click = (title: string) => fireEvent.click(screen.getByTitle(title));
it("combines stop and reload, selects and restores the URL and opens externally", async () => {
  const { view } = desktop();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  await screen.findByTitle("Stop");
  expect(screen.queryByTitle("Reload")).toBeNull();
  click("Stop");
  expect(view.stop).toHaveBeenCalled();
  act(() =>
    view.subscribe.mock.calls[0][0]({
      url: selection.pageUrl,
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
    }),
  );
  click("Reload");
  expect(view.reload).toHaveBeenCalled();
  const input = screen.getByLabelText("URL") as HTMLInputElement;
  act(() => input.focus());
  expect([input.selectionStart, input.selectionEnd]).toEqual([
    0,
    input.value.length,
  ]);
  expect(screen.queryByTitle("Open externally")).toBeNull();
  fireEvent.change(input, { target: { value: "draft" } });
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(input.value).toBe("draft");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.value).toBe(selection.pageUrl);
  expect(document.activeElement).not.toBe(input);
  fireEvent.mouseOver(input.parentElement!);
  click("Open externally");
  expect(open).toHaveBeenCalledWith(
    selection.pageUrl,
    "_blank",
    "noopener,noreferrer",
  );
});
it("hides the native view when empty and under the menu", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 250),
  );
  const { view } = desktop(true);
  await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
  expect(view.setVisible).not.toHaveBeenCalledWith(true);
  expect(screen.getByText("Web Preview")).toBeTruthy();
  click("More");
  expect(
    (screen.getByText("Open externally") as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(screen.getByText("localhost:5173"));
  expect(view.navigate).toHaveBeenCalledWith("http://localhost:5173/");
  expect(view.setVisible).toHaveBeenLastCalledWith(true);
  click("More");
  expect(view.setVisible).toHaveBeenLastCalledWith(false);
  fireEvent.pointerDown(document.body);
  expect(view.setVisible).toHaveBeenLastCalledWith(true);
});
it("normalizes, caps, deduplicates, removes and reopens persisted URLs", () => {
  vi.stubGlobal("localStorage", sessionStorage);
  const key = "heph.web-preview.recents";
  localStorage.setItem(
    key,
    JSON.stringify([
      "javascript:alert(1)",
      "https://EXAMPLE.org/a",
      "https://example.org/a",
      ...Array.from({ length: 7 }, (_, i) => "https://site.test/" + i),
    ]),
  );
  const panel = render(<WebPreviewPanel ctx={host()} />);
  expect(screen.getAllByTitle("Remove from recent")).toHaveLength(6);
  fireEvent.click(screen.getAllByTitle("Remove from recent")[1]);
  fireEvent.click(screen.getByText("site.test/2"));
  expect(screen.getByTitle("Web Preview").getAttribute("src")).toBe(
    "https://site.test/2",
  );
  panel.unmount();
  render(<WebPreviewPanel ctx={host()} />);
  expect(screen.queryByText("site.test/0")).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([
    "https://site.test/2",
    "https://example.org/a",
    "https://site.test/1",
    "https://site.test/3",
    "https://site.test/4",
  ]);
});
it("passes picker preferences and discards a late result after cancellation", async () => {
  const { ctx, view } = desktop();
  const snapshot = ctx.workbench.getSnapshot();
  ctx.workbench.getSnapshot = () => ({
    ...snapshot,
    locale: "zh-CN",
    activeThreadId: "",
  });
  document.documentElement.dataset.theme = "dark";
  await screen.findByTitle("拾取元素");
  await act(async () => {
    click("拾取元素");
  });
  expect(view.pickElement).toHaveBeenCalledWith({
    requestId: expect.any(String),
    locale: "zh-CN",
    theme: "dark",
    canSend: false,
  });
  expect(ctx.actions.invoke).toHaveBeenCalledWith(
    "composer.attachContext",
    expect.objectContaining({ target: { workspaceId: "w" } }),
  );
  let finish!: () => void;
  view.pickElement.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(selection);
      }),
  );
  ctx.actions.invoke.mockClear();
  click("拾取元素");
  expect(view.pickElement).toHaveBeenCalledWith({
    requestId: expect.any(String),
    locale: "zh-CN",
    theme: "dark",
    canSend: false,
  });
  expect(screen.getByTitle("取消拾取 (Esc)").textContent).toBe("");
  click("取消拾取 (Esc)");
  expect(view.cancelPickElement).toHaveBeenCalled();
  await act(async () => finish());
  expect(ctx.actions.invoke).not.toHaveBeenCalled();
});
it.each(["send", "copy"] as const)(
  "routes multiple elements for %s",
  async (action) => {
    const { view, ctx } = desktop();
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    view.pickElement.mockResolvedValue({
      ...selection,
      action,
      comment: "fix both",
      elements: [selection, { tagName: "input", selector: "#name" }],
    });
    ctx.actions.invoke.mockResolvedValue({ attached: true, submitted: true });
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    await act(async () => {
      click("Pick element");
    });
    expect(view.pickElement).toHaveBeenCalledWith({
      requestId: expect.any(String),
      locale: "en",
      theme: "light",
      canSend: true,
    });
    if (action === "copy") expect(ctx.actions.invoke).not.toHaveBeenCalled();
    else
      expect(ctx.actions.invoke).toHaveBeenCalledWith(
        "composer.attachContext",
        expect.objectContaining({ submit: true, title: "2 elements" }),
      );
    const text =
      action === "copy"
        ? writeText.mock.calls[0][0]
        : ctx.actions.invoke.mock.calls[0][1].text;
    expect(text).toMatch(/^fix both\n\n## Picked elements/);
    for (const part of ["#save", "#name"]) expect(text).toContain(part);
    expect(ctx.toast.show).toHaveBeenCalledWith({
      title: action === "copy" ? "Copied element context" : "Sent to chat",
    });
  },
);

it.each(["Action not registered: composer.attachContext", "Upload failed"])(
  "never infers unsupported from errors (%s)",
  async (message) => {
    const { ctx, view } = desktop();
    ctx.actions.invoke
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce({ inserted: true });
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    await act(async () => {
      click("Pick element");
    });
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(1);
  },
);

it.each(["Default", "Work"])(
  "leaves ephemeral browsing with a blank %s view",
  async (name) => {
    const { view } = desktop(true);
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    click("More");
    fireEvent.click(screen.getByText("Ephemeral"));
    await waitFor(() => expect(view.subscribe).toHaveBeenCalledTimes(2));
    const url = "https://private.test/secret?code=x";
    act(() =>
      view.subscribe.mock.calls[1][0]({
        url,
        title: "",
        loading: false,
        canGoBack: false,
        canGoForward: false,
      }),
    );
    const input = screen.getByLabelText("URL") as HTMLInputElement;
    expect(input.value).toBe(url);
    expect(localStorage.getItem("heph.web-preview.recents")).toBe("[]");
    click("More");
    fireEvent.click(screen.getByText(name));
    await waitFor(() => expect(view.subscribe).toHaveBeenCalledTimes(3));
    expect(input.value).toBe("");
    expect(view.navigate).not.toHaveBeenCalled();
    expect(localStorage.getItem("heph.web-preview.recents")).toBe("[]");
  },
);

it("stores only origins and paths for new and existing recent URLs", () => {
  const key = "heph.web-preview.recents";
  localStorage.setItem(
    key,
    JSON.stringify(["https://old.test/a?key=x#secret"]),
  );
  const url = "https://example.test/path?code=x#token=y";
  render(<WebPreviewPanel ctx={host()} params={{ url }} />);
  expect(screen.getByTitle("Web Preview").getAttribute("src")).toBe(url);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([
    "https://example.test/path",
    "https://old.test/a",
  ]);
});

it("clears cookies on the active ephemeral view", async () => {
  const { browser, view } = desktop(true);
  await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
  const clearCookies = vi.fn(async () => {});
  Object.assign(view, { clearCookies });
  click("More");
  fireEvent.click(screen.getByText("Ephemeral"));
  await waitFor(() => expect(view.subscribe).toHaveBeenCalledTimes(2));
  click("More");
  fireEvent.click(screen.getByText("Clear cookies"));
  expect(clearCookies).toHaveBeenCalledOnce();
  expect(browser.clearProfile).not.toHaveBeenCalled();
});

it("reports failure when the composer declines the attachment", async () => {
  const { ctx, view } = desktop();
  ctx.actions.invoke.mockResolvedValue({ attached: false, submitted: false });
  await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
  await act(async () => {
    click("Pick element");
  });
  expect(ctx.toast.show.mock.calls).toEqual([
    [{ title: "Could not attach to chat" }],
  ]);
});

it("removes credentials, query and hash from shared URLs", () => {
  const { text } = formatSelection({
    ...selection,
    pageUrl: "https://secret@example.org/path?token=secret#secret",
  });
  expect(text).toContain("https://example.org/path");
  expect(text).not.toContain("secret");
});
it("resyncs an inline preview on rerender", () => {
  const ctx = host();
  const preview = (content: string) => (
    <HtmlPreview
      ctx={ctx}
      target={{ workspaceId: "w", path: "a.html", file: { content } }}
    />
  );
  const panel = render(preview("a"));
  panel.rerender(preview("b"));
  expect(screen.getByTitle("a.html").getAttribute("srcdoc")).toBe("b");
});
it.each(["profile", "tab"])(
  "invalidates a pending attachment when the %s changes",
  async (mode) => {
    const { ctx, view } = desktop();
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    let resolve!: () => void;
    const pending = {
      promise: new Promise<void>((done) => (resolve = done)),
      resolve: () => resolve(),
    };
    ctx.actions.invoke.mockReturnValueOnce(pending.promise);
    await act(async () => {
      click("Pick element");
    });
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(1);
    if (mode === "profile") {
      click("More");
      fireEvent.click(screen.getByText("Work"));
    } else act(() => ctx.inspector.subscribe.mock.calls[0][0]());
    await act(async () => pending.resolve());
    expect(ctx.toast.show).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "checks the target before a typed fallback (changed=%s)",
  async (changed) => {
    const { ctx, view } = desktop();
    await waitFor(() => expect(view.subscribe).toHaveBeenCalled());
    const snapshot = ctx.workbench.getSnapshot();
    ctx.workbench.getSnapshot = () => snapshot;
    Object.assign(ctx.actions, {
      invokeActionResult: async () => {
        if (changed) snapshot.activeThreadId = "other";
        return { status: "unsupported" };
      },
    });
    ctx.actions.invoke.mockResolvedValue({ inserted: true });
    await act(async () => {
      click("Pick element");
    });
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(changed ? 0 : 1);
    if (!changed)
      expect(ctx.actions.invoke).toHaveBeenCalledWith(
        "composer.insertText",
        expect.anything(),
      );
  },
);

async function bridgeFixture() {
  const frames: Array<BridgeState | BridgeResponse> = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: (message: string) => frames.push(JSON.parse(message)),
    close: vi.fn(),
    onmessage: vi.fn(),
    onopen: vi.fn(),
    onclose: vi.fn(),
  };
  const open = vi.fn(() => socket as unknown as WebSocket);
  const fixture = desktop(false, { open });
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("/api/plugins/web-preview/bridge"),
  );
  act(() => {
    socket.onopen();
  });
  const state = () => frames.filter((x) => x.type === "state").at(-1)!.tabs[0];
  const emit = (url: string) =>
    act(() =>
      fixture.view.subscribe.mock.calls[0][0]({
        url,
        title: "Example",
        loading: false,
        canGoBack: true,
        canGoForward: false,
      }),
    );
  async function call(
    method: string,
    params = {},
    workspaceId = "w",
    grantRevision = state().revision,
    expiresAt = Date.now() + 10000,
  ) {
    await socket.onmessage({
      data: JSON.stringify({
        type: "request",
        tabId: state().tabId,
        requestId: "req",
        grantRevision,
        expiresAt,
        workspaceId,
        method,
        params,
        origin: "https://example.org",
      }),
    });
    expect(frames.at(-1)).toMatchObject({ type: "response", requestId: "req" });
    const response = frames.at(-1);
    if (response?.type !== "response") throw Error("Expected bridge response");
    return response.result;
  }
  function ack(revision = state().revision) {
    act(() => {
      socket.onmessage({
        data: JSON.stringify({
          type: "published",
          tabId: state().tabId,
          revision,
        }),
      });
    });
  }
  return { ...fixture, open, socket, call, state, emit, ack };
}

it("enforces consent and immediately clears both grants on a cross-origin navigation", async () => {
  const { view, state, call, emit, socket, panel, ack } = await bridgeFixture();
  expect(state()).toMatchObject({
    shared: "none",
    url: "",
    origin: "",
    title: "",
  });
  expect(await call("snapshot")).toMatchObject({
    code: "browser_grant_required",
  });
  expect(view.snapshot).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Share with agents"));
  expect(state()).toMatchObject({
    shared: "read",
    url: selection.pageUrl,
    title: "Example",
  });
  expect(await call("snapshot")).toMatchObject({ tree: "hello" });
  expect(view.snapshot).toHaveBeenCalledWith({
    expectedOrigin: "https://example.org",
  });
  view.snapshot.mockRejectedValueOnce(Error("IPC failure: browser_stale_ref"));
  expect(await call("snapshot")).toMatchObject({ code: "browser_stale_ref" });
  expect(await call("click")).toMatchObject({
    code: "browser_control_required",
  });
  expect(view.click).not.toHaveBeenCalled();
  ack();
  fireEvent.click(screen.getByText("Shared"));
  fireEvent.click(screen.getByText("Allow actions"));
  expect(await call("click", { generation: "g", ref: "1" })).toMatchObject({
    code: "browser_stale_ref",
  });
  expect(view.click).toHaveBeenCalledOnce();
  expect(
    await call("navigate", { url: "https://example.org:9000/" }),
  ).toMatchObject({ code: "browser_cross_origin_blocked" });
  expect(view.navigate).toHaveBeenCalledOnce();
  expect(await call("navigate", { url: "https://example.org/path" })).toEqual({
    ok: true,
  });
  expect(view.navigate).toHaveBeenLastCalledWith(
    "https://example.org/path",
    "https://example.org",
  );
  emit("https://example.org/path?q=secret#token");
  expect(state().url).toBe("https://example.org/path");
  expect(state().shared).toBe("actions");
  emit("https://other.org/path");
  expect(state()).toMatchObject({
    shared: "none",
    url: "",
    origin: "",
    title: "",
  });
  expect(screen.queryByText("Allow actions")).toBeNull();
  fireEvent.click(screen.getByLabelText("Share with agents"));
  expect(state().shared).toBe("read");
  ack();
  fireEvent.click(screen.getByText("Shared"));
  expect(screen.getByText("Allow actions").getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.click(screen.getByText("Stop sharing"));
  expect(state().shared).toBe("none");
  panel.unmount();
  expect(socket.close).toHaveBeenCalledOnce();
});

it("rejects foreign requests and drops in-flight responses when workspace changes", async () => {
  const { ctx, subscribe, view, state, call } = await bridgeFixture();
  fireEvent.click(screen.getByLabelText("Share with agents"));
  expect(await call("snapshot", {}, "foreign")).toMatchObject({
    code: "browser_grant_required",
  });
  expect(view.snapshot).not.toHaveBeenCalled();
  const pending = call("snapshot");
  vi.spyOn(ctx.workbench, "getSnapshot").mockReturnValue({
    locale: "en",
    activeWorkspaceId: "new",
    activeThreadId: "t",
  });
  act(() => subscribe.mock.calls[0][0]());
  expect(state()).toMatchObject({
    workspaceId: "new",
    shared: "none",
    url: "",
  });
  expect(await pending).toMatchObject({ code: "browser_grant_required" });
});

it("re-announces current grants after reconnect and cancels retries on teardown", async () => {
  const { socket, open, state, panel, ack } = await bridgeFixture();
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByLabelText("Share with agents"));
    const read = state().revision;
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    ack();
    fireEvent.click(screen.getByText("Shared"));
    fireEvent.click(screen.getByText("Allow actions"));
    ack(read);
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    ack();
    expect(screen.getByText("Shared")).toBeTruthy();
    act(() => {
      socket.onclose();
    });
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    open.mockImplementationOnce(() => {
      throw Error("offline");
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText("Offline")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1000);
      socket.onopen();
    });
    expect(state().shared).toBe("actions");
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    ack();
    expect(screen.getByText("Shared")).toBeTruthy();
    act(() => {
      socket.onclose();
    });
    panel.unmount();
    vi.advanceTimersByTime(30000);
    expect(open).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps raw capture addresses inside the desktop client", async () => {
  const { view, call } = await bridgeFixture();
  fireEvent.click(screen.getByLabelText("Share with agents"));
  const url = "https://example.org/page?private=1#secret";
  view.snapshot.mockResolvedValueOnce({
    generation: "g",
    tree: "",
    title: "",
    url,
    truncated: false,
  });
  view.consoleMessages.mockResolvedValueOnce({
    messages: [{ url }],
    nextSince: 2,
  });
  expect(await call("snapshot")).toMatchObject({
    url: "https://example.org/page",
  });
  expect(await call("consoleMessages")).toMatchObject({
    messages: [{ url: "https://example.org/page" }],
  });
});
it("rejects old grants and expired requests after same-origin regrant", async () => {
  const { state, call, view, ack } = await bridgeFixture();
  const share = () =>
    fireEvent.click(screen.getByLabelText("Share with agents"));
  share();
  const old = state().revision;
  ack();
  fireEvent.click(screen.getByText("Shared"));
  fireEvent.click(screen.getByText("Stop sharing"));
  share();
  expect(await call("snapshot", {}, "w", old)).toMatchObject({
    code: "browser_grant_required",
  });
  expect(
    await call("snapshot", {}, "w", state().revision, Date.now() - 1),
  ).toMatchObject({ code: "browser_grant_required" });
  expect(view.snapshot).not.toHaveBeenCalled();
});
it("cancels a queued request by requestId before desktop dispatch", async () => {
  const { state, socket, view } = await bridgeFixture();
  fireEvent.click(screen.getByLabelText("Share with agents"));
  const requestId = "cancel-me";
  const pending = socket.onmessage({
    data: JSON.stringify({
      type: "request",
      requestId,
      tabId: state().tabId,
      grantRevision: state().revision,
      workspaceId: "w",
      origin: state().origin,
      method: "snapshot",
      params: {},
      expiresAt: Date.now() + 5000,
    }),
  });
  await socket.onmessage({
    data: JSON.stringify({ type: "cancel", requestId }),
  });
  await pending;
  expect(view.snapshot).not.toHaveBeenCalled();
});
