import { pageAddress } from "./page-address";
import type {
  BridgeRequest,
  BridgeResponse,
  BridgeState,
  BridgeTab,
} from "./bridge";
import type { BrowserState, DesktopBrowserView, Host } from "./host";

type Sharing = BridgeTab["shared"];
export type Transport = "connecting" | "online" | "reconnecting" | "offline";
export type Grant =
  | { kind: "none" }
  | {
      kind: "read" | "actions";
      workspaceId: string;
      origin: string;
      revision: number;
    };
type Tab = {
  status(transport: Transport): void;
  published(revision: number): void;
  state(): BridgeTab | undefined;
  request(request: BridgeRequest): Promise<unknown>;
};

const unavailable = {
  ok: false,
  code: "browser_unavailable",
  message: "Browser view unavailable.",
};
const grant = {
  ok: false,
  code: "browser_grant_required",
  message: "Wait for the user to share the tab.",
};
const blocked = {
  ok: false,
  code: "browser_cross_origin_blocked",
  message: "Only same-origin navigation is allowed.",
};

const stale = {
  ok: false,
  code: "browser_stale_ref",
  message: "Take a new snapshot.",
};

function browserFailure(error: unknown) {
  // Electron wraps IPC errors. Only forward known codes, never raw exceptions.
  const message = error instanceof Error ? error.message : "";
  if (message.includes(blocked.code)) return blocked;
  if (message.includes(stale.code)) return stale;
  return unavailable;
}

function pageOrigin(value: string) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password)
      return url.origin;
  } catch {
    /* Empty or invalid page. */
  }
  return "";
}

// One socket per plugin window, including when multiple panels stay mounted.
const windows = new WeakMap<Host, ReturnType<typeof connect>>();
function connect(ctx: Host, ws: NonNullable<Host["ws"]>) {
  const windowId = crypto.randomUUID();
  const tabs = new Map<string, Tab>();
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 500;

  let transport: Transport = "connecting";
  function setTransport(next: Transport) {
    transport = next;
    for (const tab of tabs.values()) tab.status(next);
  }
  function publish() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const state: BridgeState = {
      type: "state",
      windowId,
      tabs: Array.from(tabs.values()).flatMap((tab) => tab.state() ?? []),
    };
    try {
      socket.send(JSON.stringify(state));
    } catch {
      const failed = socket;
      reconnect();
      failed.close();
    }
  }
  function reconnect() {
    socket = undefined;
    if (tabs.size) {
      setTransport(transport === "online" ? "reconnecting" : "offline");
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, 15000);
    }
  }
  function open() {
    let connection: WebSocket;
    try {
      connection = socket = ws.open("/api/plugins/web-preview/bridge");
    } catch {
      reconnect();
      return;
    }
    connection.onopen = () => {
      if (connection !== socket) return;
      setTransport("online");
      delay = 500;
      publish();
    };
    connection.onclose = () => {
      if (connection === socket) reconnect();
    };
    const pending = new Set<string>();
    connection.onmessage = async (event) => {
      let request:
        | BridgeRequest
        | { type: "cancel"; requestId: string }
        | { type: "published"; tabId: string; revision: number };
      try {
        request = JSON.parse(event.data);
      } catch {
        return;
      }
      if (connection !== socket) return;
      if (request?.type === "published") {
        tabs.get(request.tabId)?.published(request.revision);
        return;
      }
      if (request?.type === "cancel") {
        pending.delete(request.requestId);
        return;
      }
      if (request?.type !== "request" || typeof request.requestId !== "string")
        return;
      const { requestId } = request;
      pending.add(requestId);
      // Let cancellation and tab disposal invalidate queued dispatch.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (
        !pending.has(requestId) ||
        connection !== socket ||
        connection.readyState !== WebSocket.OPEN
      )
        return;
      const tab = tabs.get(request.tabId);
      const result = tab
        ? await tab.request(request).catch(browserFailure)
        : unavailable;
      if (!pending.delete(requestId)) return;
      if (connection !== socket || connection.readyState !== WebSocket.OPEN)
        return;
      connection.send(
        JSON.stringify({
          type: "response",
          requestId,
          result,
        } satisfies BridgeResponse),
      );
    };
  }
  return {
    publish,
    add(id: string, tab: Tab) {
      tabs.set(id, tab);
      tab.status(transport);
      if (tabs.size === 1) open();
      else publish();
      return () => {
        tabs.delete(id);
        if (tabs.size) return publish();
        windows.delete(ctx);
        clearTimeout(retry);
        socket?.close();
        socket = undefined;
      };
    },
  };
}

export function registerTab(
  ctx: Host,
  view: DesktopBrowserView,
  notify: (
    grant: Grant,
    available: boolean,
    transport: Transport,
    publishedRevision?: number,
  ) => void,
) {
  if (!ctx.ws || !view.snapshot) return;
  const bridge = windows.get(ctx) ?? connect(ctx, ctx.ws);
  windows.set(ctx, bridge);
  const tabId = crypto.randomUUID();
  const workspace = () => ctx.workbench.getSnapshot().activeWorkspaceId;
  let workspaceId = workspace();
  let url = "",
    title = "",
    origin = "";
  let current: Grant = { kind: "none" };
  let transport: Transport = "connecting";
  let publishedRevision: number | undefined;
  let revision = 0;
  function report() {
    notify(
      current,
      Boolean(workspaceId && origin),
      transport,
      publishedRevision,
    );
  }
  function share(mode: Sharing) {
    if (mode === "actions" && current.kind === "none") return;
    revision++;
    current =
      workspaceId && origin && mode !== "none"
        ? { kind: mode, workspaceId, origin, revision }
        : { kind: "none" };
    publishedRevision = undefined;
    report();
    bridge.publish();
  }
  const unsubscribe = ctx.workbench.subscribe?.(() => {
    if (workspaceId === workspace()) return;
    workspaceId = workspace();
    share("none");
  });

  const remove = bridge.add(tabId, {
    status(next) {
      transport = next;
      if (next !== "online") publishedRevision = undefined;
      report();
    },
    published(value) {
      if (
        transport === "online" &&
        current.kind !== "none" &&
        value === current.revision &&
        publishedRevision !== value
      ) {
        publishedRevision = value;
        report();
      }
    },
    state() {
      if (!workspaceId) return;
      if (current.kind === "none")
        return {
          tabId,
          workspaceId,
          shared: "none",
          url: "",
          title: "",
          origin: "",
        };
      return {
        tabId,
        workspaceId: current.workspaceId,
        shared: current.kind,
        revision: current.revision,
        url: pageAddress(url),
        title,
        origin: current.origin,
      };
    },
    async request({
      grantRevision,
      expiresAt,
      workspaceId: target,
      origin: expectedOrigin,
      method,
      params,
    }) {
      if (
        current.kind === "none" ||
        grantRevision !== current.revision ||
        !Number.isSafeInteger(expiresAt) ||
        Date.now() >= expiresAt ||
        target !== current.workspaceId ||
        workspace() !== target
      )
        return grant;
      if (expectedOrigin !== current.origin) return blocked;
      const before = revision;
      const options = { ...params, expectedOrigin };
      let result: unknown;
      switch (method) {
        case "snapshot": {
          const page = await view.snapshot?.(options);
          if (!page) return unavailable;
          if (pageOrigin(page.url) !== expectedOrigin) return grant;
          result = { ...page, url: pageAddress(page.url) };
          break;
        }
        case "consoleMessages": {
          const entries = await view.consoleMessages?.(options);
          if (!entries) return unavailable;
          result = {
            ...entries,
            messages: entries.messages.map((entry) =>
              entry.url ? { ...entry, url: pageAddress(entry.url) } : entry,
            ),
          };
          break;
        }
        case "screenshot":
          result = await view[method]?.(options);
          break;
        default: {
          if (current.kind !== "actions")
            return {
              ok: false,
              code: "browser_control_required",
              message: "Wait for the user to allow actions.",
            };
          if (method === "navigate") {
            if (
              typeof params.url !== "string" ||
              pageOrigin(params.url) !== origin
            )
              return blocked;
            await view.navigate(params.url, expectedOrigin);
            result = { ok: true };
          } else if (
            method === "click" ||
            method === "type" ||
            method === "pressKey"
          ) {
            const { generation, ref, text, key } = params;
            if (typeof generation !== "string" || !generation) return stale;
            const scope = { expectedOrigin, generation };
            if (method === "pressKey" && typeof key === "string") {
              result = await view.pressKey?.({
                ...scope,
                key,
                ref: typeof ref === "string" ? ref : undefined,
              });
            } else if (method === "click" && typeof ref === "string") {
              result = await view.click?.({
                ...scope,
                ref,
                button: params.button === "right" ? "right" : "left",
                doubleClick: params.doubleClick === true,
              });
            } else if (
              method === "type" &&
              typeof ref === "string" &&
              typeof text === "string"
            ) {
              result = await view.type?.({
                ...scope,
                ref,
                text,
                submit: params.submit === true,
              });
            }
            if (
              result &&
              typeof result === "object" &&
              "error" in result &&
              result.error === stale.code
            )
              result = stale;
          }
        }
      }
      // A navigation or a revoke during capture invalidates even an otherwise successful result.
      if (before !== revision || target !== workspace()) return grant;
      return result ?? unavailable;
    },
  });
  return {
    share,
    update(state: BrowserState) {
      const next =
        state.status === "crashed" || state.status === "disposed"
          ? ""
          : pageOrigin(state.url);
      if (url === state.url && title === state.title && origin === next) return;
      url = state.url;
      title = state.title;
      if (origin !== next) {
        origin = next;
        share("none");
      } else if (current.kind !== "none") bridge.publish();
    },
    dispose() {
      revision++;
      unsubscribe?.();
      remove();
    },
  };
}
