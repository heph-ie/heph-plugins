// @vitest-environment node
import { it, expect, vi, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  statSync,
  symlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { nativeStore, secretStore, fileStore } from "./secrets";
import { credentials, overleaf, type Account, type State } from "./accounts";
import { adapter, redact, type Target } from "./adapters";
import apply from "./host";
import { enrollment } from "./accounts";
import { statusRecords } from "./repository";
import type {
  HephHostContext,
  GitCredentialProvider,
  AgentToolSpec,
  AgentToolCallerContext,
  HttpRequest,
  HttpRouteResponse,
} from "@heph/plugin-sdk/host";
const dirs: string[] = [];
function temp() {
  const d = mkdtempSync(join(tmpdir(), "forge-test-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
it.each([true, false])(
  "keeps encoded and raw secrets off argv (mac=%s)",
  async (mac) => {
    const value = 'a" b\nline',
      encoded = Buffer.from(value).toString("base64");
    const exec = vi.fn(
      async (_file: string, _args: string[], _stdin?: string) => encoded,
    );
    const s = nativeStore(mac, exec);
    await s.set("alice", value);
    expect(await s.get("alice")).toBe(value);
    await s.delete("alice");
    for (const [, args] of exec.mock.calls) {
      expect(args.join(" ")).not.toContain(encoded);
      expect(args.join(" ")).not.toContain(value);
    }
    expect(exec.mock.calls[0][2]).toContain(encoded);
    if (mac)
      expect(exec.mock.calls[0].slice(0, 2)).toEqual([
        "/usr/bin/security",
        ["-i"],
      ]);
    await expect(s.set('a"\nexit', value)).rejects.toThrow();
  },
);
it("falls back on unavailable keychain and refuses file or directory links", async () => {
  const d = temp(),
    file = join(d, "secrets.json");
  const s = await secretStore(d, "darwin", {}, async () => {
    throw Error();
  });
  expect(s.backendName).toBe("file");
  await s.set("a", "token");
  await s.set("b", "value");
  await s.delete("b");
  expect(await s.get("a")).toBe("token");
  expect(statSync(file).mode & 511).toBe(384);
  expect(statSync(d).mode & 511).toBe(448);
  const link = join(temp(), "link");
  symlinkSync(d, link);
  await expect(fileStore(link).set("a", "b")).rejects.toThrow();
  const dir = temp();
  symlinkSync(file, join(dir, "secrets.json"));
  await expect(fileStore(dir).get("a")).rejects.toThrow();
});
const a: Account = {
  provider: "github",
  id: "one",
  username: "u",
  label: "work",
  host: "forge.test:4433",
  serverUrl: "https://forge.test:4433",
  authMethod: "token",
  isDefault: false,
};
it("D20/D40 applies explicit, binding, default and unique matches without anonymous downgrade", async () => {
  const state: State = { accounts: [], bindings: [] },
    store = fileStore(temp());
  const provider = credentials(state, store);
  const resolve = (accountId?: string, port = 4433) =>
    provider.resolve({
      protocol: "https",
      host: "FORGE.TEST",
      port,
      path: "x/y",
      workspaceId: "ws",
      signal: new AbortController().signal,
      operation: "push",
      accountId,
    });
  expect(await resolve()).toEqual({ kind: "none" });
  state.accounts.push(a);
  expect(await resolve()).toMatchObject({ code: "SECRET_UNAVAILABLE" });
  await store.set("one", "secret");
  expect(await resolve()).toMatchObject({ kind: "matched" });
  expect(await resolve("one", 443)).toMatchObject({ code: "ACCOUNT_MISSING" });
  const b = { ...a, id: "two" };
  state.accounts.push(b);
  expect(await resolve()).toMatchObject({ code: "ACCOUNT_AMBIGUOUS" });
  b.isDefault = true;
  expect(await resolve()).toMatchObject({ code: "SECRET_UNAVAILABLE" });
  state.bindings.push({
    workspaceId: "ws",
    remoteName: "origin",
    remoteIdentity: a.serverUrl + "/x/y",
    accountId: "one",
  });
  expect(await resolve()).toMatchObject({ lease: { accountId: "one" } });
  expect(await resolve("two")).toMatchObject({ code: "SECRET_UNAVAILABLE" });
  expect(await resolve("unknown")).toMatchObject({ code: "ACCOUNT_MISSING" });
});
it.each([
  "www.overleaf.com/project",
  "overleaf.com/project",
  "git.overleaf.com",
])("normalizes %s", (host) => {
  expect(overleaf("https://" + host + "/abc")).toMatchObject({
    url: "https://git.overleaf.com/abc",
    username: "git",
  });
});
it("maps private Overleaf and rejects embedded credentials", () => {
  expect(
    overleaf(
      "https://web.test/project/id",
      "https://git.test/git",
      "https://web.test",
    ).url,
  ).toBe("https://git.test/git/id");
  expect(() => overleaf("https://u:p@git.overleaf.com/id")).toThrow();
});
const target: Target = {
  ...a,
  repo: "team/repo",
  url: a.serverUrl + "/team/repo",
  branch: "topic",
  sha: "deadbeef",
};
it.each(["github", "gitlab", "gitea"] as const)(
  "exercises %s against a local API fixture",
  async (provider) => {
    const paths: string[] = [];
    const server = createServer((req, res) => {
      const p = req.url!;
      paths.push(p);
      if (!req.headers.authorization?.endsWith("fixture-token"))
        res.statusCode = 401;
      if (p.includes("/actions/tasks")) res.statusCode = 404;
      const item = {
        id: 2,
        number: 2,
        title: "Review",
        body: "fixture-token",
        status: "failed",
      };
      const data = p.endsWith("/user")
        ? item
        : p.includes("/branches/")
          ? { commit: { id: target.sha, sha: target.sha } }
          : p.includes("check-runs")
            ? { check_runs: [item] }
            : p.endsWith("/logs") || p.endsWith("/trace")
              ? "password=oops"
              : req.method === "POST" || p.endsWith("/2")
                ? item
                : [item];
      res.end(JSON.stringify(data));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as { port: number };
    try {
      const api = await adapter(
        { ...target, provider },
        "fixture-token",
        (url, init) =>
          fetch(
            "http://127.0.0.1:" + port + String(url).slice(a.serverUrl.length),
            init,
          ),
      );
      expect(await api.test()).toBe(true);
      expect((await api.list(false))[0].body).toBe("[redacted]");
      expect(await api.list(true)).toHaveLength(1);
      expect(await api.detail(2, true)).toMatchObject({ number: 2 });
      expect(await api.create({ title: "test", base: "stable" })).toMatchObject(
        { number: 2 },
      );
      await api.comment({ number: 2, body: "ok" });
      expect(JSON.stringify(await api.checks())).not.toContain("oops");
      expect(
        paths.some((p) =>
          p.includes(
            provider === "gitlab"
              ? "/api/v4/projects/team%2Frepo"
              : provider === "gitea"
                ? "/api/v1/repos/team/repo"
                : "/api/v3/repos/team/repo",
          ),
        ),
      ).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);
it("only uses gh for an unconfigured GitHub host", async () => {
  const cli = vi.fn(async () => "token");
  await adapter(target, undefined, fetch, cli);
  await expect(
    adapter({ ...target, account: a }, undefined, fetch, cli),
  ).rejects.toThrow("SECRET_UNAVAILABLE");
  expect(cli).toHaveBeenCalledTimes(1);
  expect(redact("Bearer xxx\n" + "a".repeat(14000))).toHaveLength(12000);
});
it.each(["overleaf", "generic"] as const)(
  "gates reviews on %s",
  async (provider) => {
    const api = await adapter({ ...target, provider });
    expect(api.capabilities.reviews).toBe(false);
    expect(() => api.list(true)).toThrow("UNSUPPORTED_CAPABILITY");
  },
);
it("enrolls only via POST and invalidates a prepared approval on HEAD change", async () => {
  vi.stubEnv("HEPH_FORGE_SECRET_BACKEND", "file");
  const dir = temp();
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  git("init", "-b", "topic");
  const commit = () =>
    git(
      "-c",
      "user.email=test@example.org",
      "-c",
      "user.name=Test",
      "commit",
      "--allow-empty",
      "-m",
      "ok",
    );
  commit();
  git("remote", "add", "origin", target.url);
  writeFileSync(join(dir, "test.tex"), "");
  const methods: Record<string, (p: unknown) => unknown> = {},
    tools: Record<string, AgentToolSpec> = {};
  let route!: (r: HttpRequest) => Promise<HttpRouteResponse>,
    provider!: GitCredentialProvider;
  await apply({
    storage: {
      resolvePath: () => "",
      delete: () => {},
      dataDir: temp(),
      readJson: () => undefined,
      writeJson: vi.fn(),
    },
    rpc: {
      dispatch: async () => ({ rootPath: dir }),
      register: (s) => (methods[s.method] = s.handler),
    },
    gitCredentials: { register: (p) => (provider = p) },
    http: { register: (s) => (route = s.handler as typeof route) },
    agentTools: {
      register: (s) => (tools[s.name] = s),
      list: () => [],
      get: () => undefined,
    },
  } as Partial<HephHostContext> as HephHostContext);
  const { id } = (await methods["forge.save"]({ ...a, id: "" })) as {
    id: string;
  };
  await expect(
    methods["forge.save"]({ ...a, id, serverUrl: "https://other.test" }),
  ).rejects.toThrow("ACCOUNT_MISSING");
  expect(
    (
      await route({
        method: "GET",
        url: "/plugins/heph.forge/accounts/" + id + "/secret",
        headers: {},
        async *[Symbol.asyncIterator]() {},
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await route({
        method: "POST",
        url: "/plugins/heph.forge/accounts/" + id + "/secret",
        headers: { "content-type": "application/octet-stream" },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from("private-fixture");
        },
      })
    ).status,
  ).toBe(204);
  expect(JSON.stringify(await methods["forge.accounts"]({}))).not.toContain(
    "private-fixture",
  );
  expect(provider.id).toBe("heph.forge");
  const caller = {
    workspaceId: "w",
    signal: new AbortController().signal,
  } as AgentToolCallerContext;
  expect(await methods["forge.sync"](caller)).toMatchObject({
    changed: ["test.tex"],
    target: { branch: "topic" },
  });
  const tool = tools.forge_create_change_request;
  expect(tool.routing?.intent).toBe("forge");
  const comment = tools.forge_comment;
  const body = "x".repeat(11995) + " tail";
  const input = { number: 1, issue: true, body };
  expect(() => comment.parseInput!({ ...input, extra: 1 })).toThrow(
    "INVALID_INPUT",
  );
  expect(() => comment.parseInput!({ ...input, body: " \t" })).toThrow(
    "INVALID_INPUT",
  );
  for (const text of [
    "password=oops",
    "Bearer xyz",
    "private-fixture",
    "ghp_abcd",
  ]) {
    await expect(
      comment.prepare!({ ...input, body: text }, caller),
    ).rejects.toThrow("SENSITIVE_DRAFT");
  }
  const post = await comment.prepare!(input, caller);
  if (!post.execute) throw Error(post.code);
  expect(post.confirm?.detail?.endsWith("\n\nComment\n" + body)).toBe(true);
  expect(Object.isFrozen(post.confirm)).toBe(true);
  input.body = "different";
  const request = vi.fn(async (_url: string, init: RequestInit) =>
    Response.json({ body: JSON.parse(String(init.body)).body }),
  );
  vi.stubGlobal("fetch", request);
  await post.execute();
  expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({ body });
  git("remote", "set-url", "origin", "https://git.overleaf.com/project");
  await expect(
    tool.prepare!({ title: "title", body: "text", base: "main" }, caller),
  ).rejects.toThrow("UNSUPPORTED_CAPABILITY");
  git("remote", "set-url", "origin", target.url);
  const approval = await tool.prepare!(
    { base: "stable", title: "review", body: "description" },
    caller,
  );
  if (!approval.execute) throw Error(approval.code);
  expect(approval.confirm?.detail).toContain(
    git("rev-parse", "HEAD").toString().trim(),
  );
  commit();
  await expect(approval.execute()).resolves.toEqual({
    ok: false,
    code: "TARGET_CHANGED",
  });
});
it("selects Secret Service only for a reachable session and honors file override", async () => {
  const exec = vi.fn(async () => "ok"),
    env = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/fixture" };
  expect((await secretStore(temp(), "linux", env, exec)).backendName).toBe(
    "secret-tool",
  );
  expect((await secretStore(temp(), "linux", {}, exec)).backendName).toBe(
    "file",
  );
  exec.mockClear();
  expect(
    (
      await secretStore(
        temp(),
        "darwin",
        { HEPH_FORGE_SECRET_BACKEND: "file" },
        exec,
      )
    ).backendName,
  ).toBe("file");
  expect(exec).not.toHaveBeenCalled();
});
it("matches decoded Git paths to escaped workspace identities without crossing ports", async () => {
  const store = fileStore(temp());
  await store.set(a.id, "one");
  const resolve = credentials(
    {
      accounts: [a, { ...a, id: "two" }],
      bindings: [
        {
          workspaceId: "w",
          remoteName: "origin",
          remoteIdentity: a.serverUrl + "/a%20b%23c",
          accountId: a.id,
        },
      ],
    },
    store,
  ).resolve;
  const req = {
    protocol: "https",
    operation: "fetch",
    host: "forge.test",
    port: 4433,
    path: "a b#c",
    workspaceId: "w",
    signal: new AbortController().signal,
  } as const;
  expect(await resolve(req)).toMatchObject({ lease: { accountId: a.id } });
  expect(await resolve({ ...req, port: 8443 })).toEqual({ kind: "none" });
});
it("blocks stale remote heads and never follows an API redirect with credentials", async () => {
  const request = vi.fn(async () =>
    Response.json({ commit: { sha: "stale" } }),
  );
  const api = await adapter(target, "token", request);
  await expect(api.create({ base: "main", title: "draft" })).rejects.toThrow(
    "PUSH_HEAD_FIRST",
  );
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ redirect: "manual" }),
  );
});
it.each(["R", "C"])(
  "consumes the extra %s path even when it resembles a conflict",
  (kind) => {
    const record =
      "2 " +
      kind +
      ". N... 100644 100644 100644 abc def " +
      kind +
      "100 new.tex";
    expect(statusRecords(record + "\0u fake.tex\0? next.tex")).toEqual([
      record,
      "? next.tex",
    ]);
  },
);
it("aborting during branch preflight prevents the POST", async () => {
  const controller = new AbortController();
  const request = vi.fn(async () => {
    controller.abort();
    return Response.json({ commit: { sha: target.sha } });
  });
  const api = await adapter(
    target,
    "fixture-token",
    request,
    undefined,
    controller.signal,
  );
  await expect(
    api.create({ title: "review", base: "main", body: "text" }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(request).toHaveBeenCalledOnce();
});
it.each([true, false])(
  "isolates a partially written secret from the active default (replacement %s)",
  async (replacement) => {
    const state: State = {
      accounts: [{ ...a, isDefault: true }],
      bindings: [],
    };
    const store = fileStore(temp());
    await store.set(a.id, "working");
    const set = store.set;
    store.set = async (id, value) => {
      await set(id, value);
      throw Error("failed verification");
    };
    let route!: (r: HttpRequest) => Promise<HttpRouteResponse>;
    const service = enrollment(
      {
        http: {
          register: (r: { handler: typeof route }) => (route = r.handler),
        },
        storage: { writeJson: vi.fn() },
      } as unknown as HephHostContext,
      state,
      store,
    );
    const { ticket } = await service.save({
      ...a,
      label: "new",
      id: replacement ? a.id : "",
      replaceSecret: true,
      isDefault: true,
    });
    expect(state.accounts).toEqual([{ ...a, isDefault: true }]);
    const result = await route({
      method: "POST",
      url: "/plugins/heph.forge/accounts/" + ticket + "/secret",
      headers: { "content-type": "application/octet-stream" },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from("new");
      },
    });
    expect(result.status).toBe(503);
    expect(state.accounts).toEqual([{ ...a, isDefault: true }]);
    expect(await store.get(a.id)).toBe("working");
    expect(await store.has(ticket!)).toBe(false);
  },
);
it("stops during async workspace resolution", async () => {
  const { repository } = await import("./repository");
  const controller = new AbortController();
  const pending = repository(
    {
      rpc: { dispatch: () => new Promise(() => {}) },
    } as unknown as HephHostContext,
    { accounts: [], bindings: [] },
    { workspaceId: "w" },
    controller.signal,
  );
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
it("flags an interrupted POST for reconciliation", async () => {
  const controller = new AbortController();
  const api = await adapter(
    target,
    "fixture-token",
    async () => {
      controller.abort();
      throw controller.signal.reason;
    },
    undefined,
    controller.signal,
  );
  await expect(api.comment({ number: 1, body: "comment" })).rejects.toThrow(
    "WRITE_OUTCOME_UNKNOWN",
  );
});
it("serializes deletion behind a pending replacement and removes both keys", async () => {
  const state: State = { accounts: [a], bindings: [] };
  const store = fileStore(temp());
  await store.set(a.id, "old");
  let route!: (r: HttpRequest) => Promise<HttpRouteResponse>;
  const service = enrollment(
    {
      http: { register: (r: { handler: typeof route }) => (route = r.handler) },
      storage: { writeJson: vi.fn() },
    } as unknown as HephHostContext,
    state,
    store,
  );
  const { ticket } = await service.save({ ...a, replaceSecret: true });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const set = store.set;
  store.set = vi.fn(async (id, value) => {
    await blocked;
    await set(id, value);
  });
  const post = route({
    method: "POST",
    url: "/plugins/heph.forge/accounts/" + ticket + "/secret",
    headers: { "content-type": "application/octet-stream" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("replacement");
    },
  });
  await vi.waitFor(() => expect(store.set).toHaveBeenCalledOnce());
  const deletion = service.remove({ id: a.id });
  expect(await store.get(a.id)).toBe("old");
  release();
  expect((await post).status).toBe(204);
  await deletion;
  expect(state.accounts).toHaveLength(0);
  expect(await store.has(a.id)).toBe(false);
  expect(await store.has(ticket!)).toBe(false);
});
