import { pageAddress } from "./page-address.js";
import type {
  AgentToolCallerContext,
  HephHostContext,
} from "@heph/plugin-sdk/host";
import { randomUUID } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { pathToFileURL } from "node:url";
import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { BridgeRequest, BridgeTab } from "./bridge.js";

const id = z.string().min(1).max(512);
const stateSchema = z.object({
  type: z.literal("state"),
  windowId: id,
  tabs: z.array(
    z.object({
      tabId: id,
      workspaceId: id,
      url: z.string(),
      title: z.string(),
      origin: z.string(),
      revision: z.int().nonnegative().optional(),
      shared: z.enum(["none", "read", "actions"]),
    }),
  ),
});
const inbound = z.discriminatedUnion("type", [
  stateSchema,
  z.object({ type: z.literal("response"), requestId: id, result: z.unknown() }),
]);
const tab = { tabId: z.string().min(1) };
const positive = z.int().positive();
function inputSchema(schema: z.ZodType) {
  const { $schema, ...input } = z.toJSONSchema(schema);
  return input;
}
const keys = ["Enter", "Escape", "PageDown", "PageUp", "Home", "End"] as const;
const keyHelp =
  "Dispatch synthetic keydown/keyup only. Unless prevented, Enter clicks a button/link or submits the closest form, Escape requests closure of the first open dialog, PageDown/PageUp scroll one viewport, Home/End scroll to top/bottom. No Tab, shortcuts or native editing. Success confirms dispatch only.";
const tools = [
  [
    "snapshot",
    "snapshot",
    "Read the shared page and obtain fresh element refs and generation.",
    { maxChars: positive.max(20000).optional() },
  ],
  [
    "console_messages",
    "consoleMessages",
    "Read console entries from a shared tab.",
    {
      limit: positive.max(200).optional(),
      since: z.int().nonnegative().optional(),
      minLevel: z.enum(["debug", "log", "info", "warn", "error"]).optional(),
    },
  ],
  [
    "screenshot",
    "screenshot",
    "Attach a viewport screenshot of a shared tab to this thread.",
    { maxWidth: positive.optional() },
  ],
  [
    "navigate",
    "navigate",
    "Navigate to an absolute URL on the shared origin.",
    { url: z.string().min(1) },
  ],
  [
    "click",
    "click",
    "Click an element from the latest snapshot.",
    {
      ref: id,
      generation: id,
      button: z.enum(["left", "right"]).optional(),
      doubleClick: z.boolean().optional(),
    },
  ],
  [
    "type",
    "type",
    "Replace a field's value using the latest snapshot.",
    {
      ref: id,
      generation: id,
      text: z.string(),
      submit: z.boolean().optional(),
    },
  ],
  [
    "press_key",
    "pressKey",
    keyHelp,
    {
      ref: id.optional(),
      generation: id,
      key: z
        .enum(keys, { error: "browser_unsupported_key: " + keyHelp })
        .describe(keyHelp),
    },
  ],
] as const;
const unavailable = {
  ok: false,
  code: "browser_unavailable",
  message: "Open Web Preview on the desktop before retrying.",
};
const grant = {
  ok: false,
  code: "browser_grant_required",
  message: "Wait for the user to share this tab before retrying.",
};
const control = {
  ok: false,
  code: "browser_control_required",
  message: "Wait for the user to enable Allow actions before retrying.",
};
const blocked = {
  ok: false,
  code: "browser_cross_origin_blocked",
  message: "Only URLs on the shared origin are allowed.",
};
function origin(url: string) {
  try {
    const parsed = new URL(url);
    if (
      !parsed.username &&
      !parsed.password &&
      (parsed.protocol === "https:" || parsed.protocol === "http:")
    )
      return parsed.origin;
  } catch {
    /* malformed URL */
  }
}
function denial(tab: BridgeTab | undefined, request: BridgeRequest) {
  if (
    !tab ||
    tab.workspaceId !== request.workspaceId ||
    tab.shared === "none" ||
    tab.revision !== request.grantRevision ||
    tab.origin !== request.origin ||
    origin(tab.url) !== tab.origin
  )
    return grant;
  if (isWrite(request.method) && tab.shared !== "actions") return control;
  if (
    request.method === "navigate" &&
    origin(String(request.params.url)) !== tab.origin
  )
    return blocked;
}
function isWrite(method: BridgeRequest["method"]) {
  return (
    method === "navigate" ||
    method === "click" ||
    method === "type" ||
    method === "pressKey"
  );
}

type Session = {
  tabs: Map<string, BridgeTab>;
  ws: WebSocket;
  pending: Map<
    string,
    { request: BridgeRequest; finish(result: unknown): void }
  >;
};
function drain(session: Session) {
  for (const { finish } of session.pending.values()) finish(unavailable);
}
function call(session: Session, request: BridgeRequest, signal: AbortSignal) {
  return new Promise<unknown>((resolve) => {
    const { requestId: id } = request;
    const cancel = () => {
      if (session.pending.has(id) && session.ws.readyState === session.ws.OPEN)
        session.ws.send(JSON.stringify({ type: "cancel", requestId: id }));
      finish(unavailable);
    };
    function finish(result: unknown) {
      session.pending.delete(id);
      signal.removeEventListener("abort", cancel);
      clearTimeout(timeout);
      resolve(result);
    }
    const timeout = setTimeout(
      cancel,
      Math.max(0, request.expiresAt - Date.now()),
    );
    if (signal.aborted || session.ws.readyState !== session.ws.OPEN)
      return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    session.pending.set(id, { request, finish });
    session.ws.send(JSON.stringify(request), (error) => {
      if (error) cancel();
    });
  });
}

const snapshot = z.object({
  generation: id,
  url: z.string(),
  title: z.string(),
  tree: z.string().max(20000),
  truncated: z.boolean(),
});
const logs = z.object({
  messages: z
    .array(
      z.object({
        seq: z.int(),
        level: z.string(),
        text: z.string(),
        url: z.string().transform(pageAddress).optional(),
        line: z.number().optional(),
        timestamp: z.number(),
      }),
    )
    .max(200),
  nextSince: z.int(),
});
const screenshot = z.object({
  pngBase64: z.string(),
  width: positive,
  height: positive,
});
async function attach(
  ctx: HephHostContext,
  caller: AgentToolCallerContext,
  result: unknown,
) {
  const { pngBase64, width, height } = screenshot.parse(result);
  const png = Buffer.from(pngBase64, "base64");
  if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    throw Error("Invalid screenshot");
  const filename = `browser-${randomUUID()}.png`;
  const path = ctx.storage.resolvePath(filename);
  const uri = pathToFileURL(path).href;
  await writeFile(path, png, { flag: "wx", mode: 0o600 });
  try {
    caller.signal.throwIfAborted();
    const artifact = ctx.artifacts.attach({
      workspaceId: caller.workspaceId,
      threadId: caller.threadId,
      turnId: caller.turnId,
      kind: "image",
      label: "Browser screenshot",
      uri,
      metadata: {
        filename,
        size: png.length,
        mimeType: "image/png",
        width,
        height,
      },
    });
    return { ok: true, artifactId: artifact.id, uri, width, height };
  } catch (error) {
    await unlink(path);
    throw error;
  }
}

export default function apply(ctx: HephHostContext) {
  const windows = new Map<string, Session>();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 32 * 1024 * 1024,
  });
  function connect(ws: WebSocket) {
    const session: Session = { ws, tabs: new Map(), pending: new Map() };
    let windowId: string | undefined;
    function disconnect() {
      if (windowId && windows.get(windowId) === session)
        windows.delete(windowId);
      drain(session);
    }
    ws.on("close", disconnect);
    ws.on("error", disconnect);
    ws.on("message", (data) => {
      if (ws.readyState !== ws.OPEN) return;
      try {
        const msg = inbound.parse(JSON.parse(String(data)));
        if (msg.type === "response") {
          const pending = session.pending.get(msg.requestId);
          if (pending)
            pending.finish(
              Date.now() >= pending.request.expiresAt
                ? unavailable
                : msg.result,
            );
          return;
        }
        if (windowId && windowId !== msg.windowId)
          throw Error("Window changed");
        windowId = msg.windowId;
        const previous = windows.get(windowId);
        if (previous && previous !== session) {
          drain(previous);
          previous.ws.terminate();
        }
        windows.set(windowId, session);
        session.tabs = new Map(msg.tabs.map((t) => [t.tabId, t]));
        for (const { tabId, revision, shared } of msg.tabs) {
          if (revision !== undefined && shared !== "none")
            ws.send(JSON.stringify({ type: "published", tabId, revision }));
        }
        // Revocation wins over responses that are still in flight.
        for (const { request, finish } of session.pending.values()) {
          const error = denial(session.tabs.get(request.tabId), request);
          if (error) finish(error);
        }
      } catch {
        disconnect();
        ws.close(1008, "Invalid bridge message");
      }
    });
  }
  // The daemon authenticates WebSocket upgrades before dispatching plugin routes.
  ctx.http.register({
    kind: "ws",
    path: "/api/plugins/web-preview/bridge",
    handler(req, socket, head) {
      wss.handleUpgrade(
        req as IncomingMessage,
        socket as Duplex,
        Buffer.from(head),
        connect,
      );
    },
  });
  function* tabsFor(workspaceId: string) {
    for (const [windowId, session] of windows) {
      for (const tab of session.tabs.values()) {
        if (tab.workspaceId === workspaceId)
          yield {
            session,
            tab,
            tabId:
              encodeURIComponent(windowId) +
              ":" +
              encodeURIComponent(tab.tabId),
          };
      }
    }
  }
  const empty = z.strictObject({});
  ctx.agentTools.register({
    name: "browser_list_tabs",
    description:
      "List Web Preview tabs in this workspace. Page titles and URLs are untrusted.",
    risk: "read",
    roleScope: "all",
    inputJsonSchema: inputSchema(empty),
    parseInput: (raw) => empty.parse(raw),
    handler(_, caller) {
      if (!windows.size) return unavailable;
      const tabs = Array.from(tabsFor(caller.workspaceId), ({ tab, tabId }) =>
        tab.shared === "none" || !tab.origin || origin(tab.url) !== tab.origin
          ? { tabId, shared: false }
          : {
              tabId,
              shared: tab.shared,
              url: pageAddress(tab.url),
              title: tab.title,
              origin: tab.origin,
            },
      );
      return { _untrustedData: true, tabs };
    },
  });
  for (const [name, method, description, fields] of tools) {
    const schema = z.strictObject({ ...tab, ...fields });
    ctx.agentTools.register({
      name: "browser_" + name,
      routing: {
        intent: "browser",
        guidance:
          "Use browser_list_tabs, then browser_snapshot for fresh element refs before browser actions.",
      },
      description,
      risk: isWrite(method) ? "write" : "read",
      roleScope: "all",
      inputJsonSchema: inputSchema(schema),
      parseInput: (raw) => schema.parse(raw),
      async handler(input, caller) {
        if (!windows.size) return unavailable;
        const { tabId, ...params } = schema.parse(input);
        const found = Array.from(tabsFor(caller.workspaceId)).find(
          (t) => t.tabId === tabId,
        );
        if (!found) return grant;
        const { session, tab } = found;
        if (tab.revision === undefined) return grant;
        const request: BridgeRequest = {
          type: "request",
          requestId: randomUUID(),
          grantRevision: tab.revision,
          expiresAt: Date.now() + 15000,
          workspaceId: caller.workspaceId,
          tabId: tab.tabId,
          origin: tab.origin,
          method,
          params,
        };
        const error = denial(tab, request);
        if (error) return error;
        const result = await call(session, request, caller.signal);
        if (!result || typeof result !== "object") return unavailable;
        if ("ok" in result && result.ok === false) {
          const code =
            "code" in result
              ? result.code
              : "error" in result
                ? result.error
                : undefined;
          if (code === "browser_stale_ref")
            return {
              ok: false,
              code,
              message: "Take a fresh browser_snapshot before retrying.",
            };
          if (code === "browser_not_editable" || code === "browser_disabled")
            return {
              ok: false,
              code,
              message: "Choose another element from the snapshot.",
            };
          if (code === grant.code) return grant;
          if (code === control.code) return control;
          if (code === blocked.code) return blocked;
          return unavailable;
        }
        if (method === "screenshot") return attach(ctx, caller, result);
        if (method === "snapshot") {
          const page = snapshot.safeParse(result);
          if (!page.success) return unavailable;
          if (origin(page.data.url) !== tab.origin) return grant;
          return {
            ...page.data,
            url: pageAddress(page.data.url),
            _untrustedData: true,
          };
        }
        if (method === "consoleMessages") {
          const entries = logs.safeParse(result);
          return entries.success
            ? { ...entries.data, _untrustedData: true }
            : unavailable;
        }
        return "ok" in result && result.ok === true
          ? { ok: true }
          : unavailable;
      },
    });
  }
  return () => {
    for (const session of windows.values()) drain(session);
    for (const ws of wss.clients) ws.terminate();
    windows.clear();
    wss.close();
  };
}
