import type {
  GitCredentialProvider,
  HephHostContext,
} from "@heph/plugin-sdk/host";
import { randomUUID } from "node:crypto";
import { accountKey, type SecretStore } from "./secrets";
import {
  platforms,
  https,
  type State,
  type Account,
  type Binding,
} from "./model";
export * from "./model";
export function account(p: Account): Account {
  if (!platforms.includes(p.provider)) throw Error("INVALID_PROVIDER");
  const u = https(p.serverUrl);
  if (!p.label.trim() || !p.username.trim() || /[\r\n\0]/.test(p.username))
    throw Error("INVALID_ACCOUNT");
  return {
    id: accountKey(p.id),
    label: p.label.trim(),
    username: p.provider === "overleaf" ? "git" : p.username.trim(),
    provider: p.provider,
    host: u.host,
    serverUrl: u.href.replace(/\/$/, ""),
    webUrl: p.webUrl ? https(p.webUrl).href.replace(/\/$/, "") : undefined,
    isDefault: p.isDefault === true,
    authMethod: "token",
  };
}
export function select(
  state: State,
  url: string,
  workspaceId?: string,
  id?: string,
) {
  const host = new URL(url).host;
  const matches = state.accounts.filter((a) => a.host === host);
  const key =
    id ??
    state.bindings.find((b) => {
      if (b.workspaceId !== workspaceId) return false;
      const saved = new URL(b.remoteIdentity),
        remote = new URL(url);
      return (
        saved.protocol === remote.protocol &&
        saved.host === remote.host &&
        decodeURIComponent(saved.pathname) ===
          decodeURIComponent(remote.pathname)
      );
    })?.accountId;
  if (key !== undefined) {
    const a = matches.find((a) => a.id === key);
    if (!a) throw Error("ACCOUNT_MISSING");
    return a;
  }
  const choice = matches.find((a) => a.isDefault);
  if (!choice && matches.length > 1) throw Error("ACCOUNT_AMBIGUOUS");
  return choice ?? matches[0];
}
export function credentials(
  state: State,
  store: SecretStore,
): GitCredentialProvider {
  return {
    id: "heph.forge",
    async resolve(q) {
      try {
        const host = new URL("https://" + q.host + (q.port ? ":" + q.port : ""))
          .host;
        const a = select(
          state,
          "https://" +
            host +
            "/" +
            q.path
              .replace(/^\//, "")
              .split("/")
              .map(encodeURIComponent)
              .join("/"),
          q.workspaceId,
          q.accountId,
        );
        if (!a) return { kind: "none" };
        const secret = await store.get(a.secretId ?? a.id);
        if (!secret) throw Error();
        return {
          kind: "matched",
          lease: {
            username: a.username,
            accountId: a.id,
            async readSecret() {
              return secret;
            },
          },
        };
      } catch (e) {
        const message = (e as Error).message;
        return {
          kind: "error",
          code:
            message === "ACCOUNT_AMBIGUOUS" || message === "ACCOUNT_MISSING"
              ? message
              : "SECRET_UNAVAILABLE",
        };
      }
    },
  };
}
export function enrollment(
  ctx: HephHostContext,
  state: State,
  store: SecretStore,
) {
  // Each reservation is single use. Replacement credentials live under a
  // fresh key until the metadata and default can be switched together.
  const pending = new Map<string, Account>();
  const tails = new Map<string, Promise<unknown>>();
  function serial<T>(id: string, work: () => Promise<T>) {
    const next = (tails.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(work);
    tails.set(id, next);
    return next.finally(() => {
      if (tails.get(id) === next) tails.delete(id);
    });
  }
  function commit(next: State) {
    ctx.storage.writeJson("accounts", next);
    Object.assign(state, next);
  }
  function activate(a: Account) {
    const accounts = state.accounts
      .filter((x) => x.id !== a.id)
      .map((x) =>
        a.isDefault && x.host === a.host ? { ...x, isDefault: false } : x,
      );
    commit({ ...state, accounts: [...accounts, a] });
  }
  function invalidate(id: string) {
    for (const [ticket, a] of pending) if (a.id === id) pending.delete(ticket);
  }
  function save(p: Account & { replaceSecret?: boolean }) {
    const id = p.id || randomUUID();
    return serial(id, async () => {
      const old = state.accounts.find((x) => x.id === id);
      if (p.id && !old) throw Error("ACCOUNT_MISSING");
      const a = account({ ...p, id });
      if (old && (old.provider !== a.provider || old.serverUrl !== a.serverUrl))
        throw Error("INVALID_ACCOUNT");
      invalidate(id);
      if (old && !p.replaceSecret) {
        if (a.isDefault && !(await store.has(old.secretId ?? id)))
          throw Error("SECRET_UNAVAILABLE");
        activate({ ...a, secretId: old.secretId });
        return { id };
      }
      const ticket = old ? randomUUID() : id;
      pending.set(ticket, a);
      setTimeout(() => pending.delete(ticket), 300000).unref();
      return { id, ticket };
    });
  }
  function remove({ id }: { id: string }) {
    return serial(id, async () => {
      invalidate(id);
      const old = state.accounts.find((x) => x.id === id);
      if (!old) throw Error("ACCOUNT_MISSING");
      const key = old.secretId ?? id;
      const previous = await store.get(key);
      if (previous) await store.delete(key);
      try {
        commit({
          accounts: state.accounts.filter((x) => x.id !== id),
          bindings: state.bindings.filter((b) => b.accountId !== id),
        });
      } catch (e) {
        if (previous) await store.set(key, previous);
        throw e;
      }
    });
  }
  ctx.http.register({
    method: "POST",
    path: "/plugins/heph.forge/accounts/",
    match: "prefix",
    async handler(req) {
      try {
        const id = /^\/plugins\/heph\.forge\/accounts\/([\w-]+)\/secret$/.exec(
          new URL(req.url!, "http://localhost").pathname,
        )?.[1];
        if (
          req.method !== "POST" ||
          !id ||
          !pending.has(id) ||
          req.headers["content-type"] !== "application/octet-stream"
        )
          return { status: 400 };
        const data: Buffer[] = [];
        let n = 0;
        for await (const chunk of req) {
          if ((n += chunk.length) > 8192) return { status: 413 };
          data.push(Buffer.from(chunk));
        }
        const value = Buffer.concat(data).toString();
        if (!value || /[\0\r\n]/.test(value)) return { status: 400 };
        const draft = pending.get(id);
        if (!draft) return { status: 404 };
        return await serial(draft.id, async () => {
          if (!pending.delete(id)) return { status: 409 };
          const old = state.accounts.find((x) => x.id === draft.id);
          try {
            await store.set(id, value);
            activate({ ...draft, secretId: id });
          } catch (e) {
            await store.delete(id).catch(() => {});
            throw e;
          }
          if (old) await store.delete(old.secretId ?? old.id).catch(() => {});
          return { status: 204 };
        });
      } catch {
        return { status: 503 };
      }
    },
  });
  return { save, remove };
}
