// @vitest-environment node
import type {
  AgentToolSpec,
  AgentToolCallerContext,
  HephHostContext,
} from "@heph/plugin-sdk/host";
import { once, getEventListeners } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import apply from "./host-plugin";
import type { BridgeRequest, BridgeTab } from "./bridge";

const origin = "https://example.org";
const tab: BridgeTab = {
  tabId: "one",
  workspaceId: "w",
  shared: "actions",
  revision: 1,
  url: origin + "/secret",
  origin,
  title: "Secret",
};
const tabId = "main:one";

async function setup() {
  const tools = new Map<string, AgentToolSpec>();
  const dir = await mkdtemp(join(tmpdir(), "web-preview-"));
  const server = createServer();
  const attach = vi.fn(() => ({ id: "artifact" }));
  const dispose = apply({
    storage: { resolvePath: (name: string) => join(dir, name) },
    artifacts: { attach },
    agentTools: {
      register: (tool: AgentToolSpec) => tools.set(tool.name, tool),
    },
    http: {
      register: (route: Parameters<HephHostContext["http"]["register"]>[0]) => {
        expect(route.path).toBe("/api/plugins/web-preview/bridge");
        if (route.kind === "ws") server.on("upgrade", route.handler);
      },
    },
  } as unknown as HephHostContext);
  onTestFinished(async () => {
    vi.useRealTimers();
    dispose();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const port = address.port;
  async function connect(windowId = "main") {
    const ws = new WebSocket(
      "ws://127.0.0.1:" + port + "/api/plugins/web-preview/bridge",
    );
    await once(ws, "open");
    async function publish(...tabs: BridgeTab[]) {
      ws.send(JSON.stringify({ type: "state", windowId, tabs }));
      ws.ping();
      await once(ws, "pong");
    }
    const request = async () =>
      JSON.parse(String((await once(ws, "message"))[0])) as BridgeRequest;
    const reply = (id: string, result: unknown) =>
      ws.send(JSON.stringify({ type: "response", requestId: id, result }));
    return { publish, request, reply, ws };
  }
  const abort = new AbortController();
  async function run(name: string, params: unknown = {}) {
    const spec = tools.get("browser_" + name)!;
    return spec.handler(spec.parseInput!(params), {
      workspaceId: "w",
      threadId: "t",
      turnId: "turn",
      signal: abort.signal,
    } as AgentToolCallerContext);
  }
  return { tools, run, connect, attach, abort };
}

it("scopes tabs and hides private metadata, enforcing read, write and same-origin grants before dispatch", async () => {
  const { tools, run, connect } = await setup();
  expect(tools.size).toBe(8);
  expect(tools.has("browser_eval")).toBe(false);
  for (const tool of tools.values()) {
    expect(tool.roleScope).toBe("all");
    expect(tool.inputJsonSchema.type).toBe("object");
    expect(tool.risk).toBe(
      /_(click|type|navigate|press_key)$/.test(tool.name) ? "write" : "read",
    );
  }
  expect(await run("list_tabs")).toMatchObject({ code: "browser_unavailable" });
  const { publish, request, reply } = await connect();
  await publish(
    { ...tab, shared: "none" },
    { ...tab, tabId: "other", workspaceId: "other" },
  );
  expect(await run("list_tabs")).toEqual({
    _untrustedData: true,
    tabs: [{ tabId, shared: false }],
  });
  for (const id of [tabId, "main:other"])
    expect(await run("snapshot", { tabId: id })).toMatchObject({
      code: "browser_grant_required",
    });
  await publish({ ...tab, shared: "read" });
  expect(
    await run("click", { tabId, ref: "1", generation: "g" }),
  ).toMatchObject({ code: "browser_control_required" });
  await publish(tab);
  for (const url of [
    origin + ":8080/",
    origin + ".attacker.com",
    "javascript:alert(1)",
    "blob:" + origin + "/id",
  ]) {
    expect(await run("navigate", { tabId, url })).toMatchObject({
      code: "browser_cross_origin_blocked",
    });
  }
  await expect(
    run("type", { tabId, ref: "1", text: "missing generation" }),
  ).rejects.toThrow();
  const nav = run("navigate", { tabId, url: origin + "/safe" });
  const req = await request();
  expect(req).toMatchObject({
    origin,
    workspaceId: "w",
    method: "navigate",
    tabId: "one",
    params: { url: origin + "/safe" },
  });
  reply(req.requestId, { ok: true });
  expect(await nav).toEqual({ ok: true });
  const click = run("click", { tabId, ref: "1", generation: "old" });
  reply((await request()).requestId, { ok: false, error: "browser_stale_ref" });
  expect(await click).toMatchObject({ ok: false, code: "browser_stale_ref" });
});

it("correlates concurrent requests within each window and discards revoked reads", async () => {
  const { run, connect } = await setup();
  const a = await connect(),
    b = await connect("second");
  await a.publish(tab);
  await b.publish(tab);
  const snapshot = run("snapshot", { tabId });
  const first = await a.request();
  const logs = run("console_messages", { tabId: "second:one" });
  const second = await b.request();
  b.reply(first.requestId, { url: tab.url, tree: "wrong" });
  b.reply(second.requestId, { messages: [], nextSince: 12 });
  expect(await logs).toEqual({
    _untrustedData: true,
    messages: [],
    nextSince: 12,
  });
  a.reply(first.requestId, {
    url: tab.url,
    tree: "right",
    title: "",
    generation: "g",
    truncated: false,
  });
  expect(await snapshot).toMatchObject({ _untrustedData: true, tree: "right" });
  const pending = run("snapshot", { tabId });
  await a.request();
  await a.publish({ ...tab, shared: "none" });
  expect(await pending).toMatchObject({ code: "browser_grant_required" });
});

it("attaches PNG bytes as a caller-scoped artifact without relaying base64", async () => {
  const { run, connect, attach } = await setup();
  const { publish, request, reply } = await connect();
  await publish({ ...tab, shared: "read" });
  const pending = run("screenshot", { tabId });
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  reply((await request()).requestId, { pngBase64, width: 1, height: 1 });
  const result = (await pending) as { uri: string };
  expect(result).toEqual({
    ok: true,
    artifactId: "artifact",
    uri: expect.stringMatching(/^file:/),
    width: 1,
    height: 1,
  });
  expect(attach).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "w",
      threadId: "t",
      turnId: "turn",
      kind: "image",
      uri: result.uri,
    }),
  );
  expect((await readFile(new URL(result.uri))).toString("base64")).toBe(
    pngBase64,
  );
});

it.each(["abort", "timeout", "disconnect"])(
  "cleans up pending calls on %s",
  async (mode) => {
    const { run, connect, abort } = await setup();
    const { publish, request, ws } = await connect();
    await publish(tab);
    if (mode === "timeout")
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = run("snapshot", { tabId });
    const command = await request();
    expect(command).toMatchObject({
      requestId: expect.any(String),
      grantRevision: 1,
      expiresAt: expect.any(Number),
    });
    const cancelled = mode === "disconnect" ? null : request();
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(1);
    if (mode === "timeout") vi.advanceTimersByTime(15000);
    if (mode === "abort") abort.abort();
    if (mode === "disconnect") ws.close();
    expect(await pending).toMatchObject({ code: "browser_unavailable" });
    if (cancelled)
      expect(await cancelled).toEqual({
        type: "cancel",
        requestId: command.requestId,
      });
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
    if (mode === "disconnect")
      expect(await run("list_tabs")).toMatchObject({
        code: "browser_unavailable",
      });
  },
);

it("acknowledges the published revision and strips query and fragment from all agent URL fields", async () => {
  const { run, connect } = await setup();
  const { ws, request, reply } = await connect();
  const url = origin + "/path?secret=1#token";
  const ack = once(ws, "message");
  ws.send(
    JSON.stringify({
      type: "state",
      windowId: "main",
      tabs: [{ ...tab, url, revision: 12 }],
    }),
  );
  expect(JSON.parse(String((await ack)[0]))).toEqual({
    type: "published",
    tabId: "one",
    revision: 12,
  });
  expect(await run("list_tabs")).toMatchObject({
    tabs: [{ url: origin + "/path" }],
  });
  const page = run("snapshot", { tabId });
  reply((await request()).requestId, {
    generation: "g",
    url,
    title: "",
    tree: "",
    truncated: false,
  });
  expect(await page).toMatchObject({ url: origin + "/path" });
  const logs = run("console_messages", { tabId });
  reply((await request()).requestId, {
    messages: [
      {
        seq: 1,
        level: "debug",
        text: "hello",
        timestamp: 1,
        url: "https://cdn.test/file.js?key=secret#frag",
      },
    ],
    nextSince: 1,
  });
  expect(await logs).toMatchObject({
    messages: [{ url: "https://cdn.test/file.js" }],
  });
});
it("rejects unsupported keyboard semantics before dispatch", async () => {
  const { run } = await setup();
  await expect(
    run("press_key", { tabId, generation: "g", key: "Tab" }),
  ).rejects.toThrow("browser_unsupported_key");
});
