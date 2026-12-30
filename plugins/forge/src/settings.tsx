import { useEffect, useState } from "react";
import {
  platforms,
  overleaf,
  https,
  type Account,
  type Platform,
  type Binding,
} from "./model";
import { locale, type Context } from "../../../tools/plugin-ui";
import type { Scope } from "./repository";
import {
  Button,
  Input,
  Field,
  Dialog,
  ConfirmDialog,
  Select,
  SettingsPage,
  SettingsCard,
  SettingsRow,
  StatusBadge,
  Switch,
} from "@heph/ui";
import { GitFork, Pencil, Plus, Trash2, Star } from "lucide-react";
type Metadata = Account & { secretBackend: string; hasSecret: boolean };
type Remote = { name: string; fetch: { url: string } | null };
export function Settings({ ctx, scope }: { ctx: Context; scope: Scope }) {
  const t = locale(ctx);
  const [accounts, list] = useState<Metadata[]>([]),
    [bindings, bind] = useState<Binding[]>([]),
    [remotes, load] = useState<Remote[]>([]);
  const [draft, edit] = useState<Account>(),
    [deleting, remove] = useState(""),
    [password, token] = useState(""),
    [testing, test] = useState<Account>(),
    [url, setUrl] = useState(""),
    [busy, wait] = useState(false),
    [message, show] = useState("");
  const rpc = ctx.rpc;
  const refresh = async () => {
    const data = await rpc.call<{ accounts: Metadata[]; bindings: Binding[] }>(
      "forge.accounts",
    );
    list(data.accounts);
    bind(data.bindings);
    if (scope.workspaceId)
      load(
        await rpc
          .call<Remote[]>("worktree.remotes", {
            workspaceId: scope.workspaceId,
            threadId: scope.threadId,
          })
          .catch(() => []),
      );
  };
  useEffect(() => {
    void refresh().catch(() => show(t("Accounts unavailable", "无法读取账号")));
  }, []);
  const act = (fn: () => Promise<unknown>) => {
    wait(true);
    show("");
    fn()
      .then(refresh)
      .then(() => show(t("Done", "完成")))
      .catch(() =>
        show(
          t(
            "Check the account, token, URL and destination.",
            "请检查账号、令牌、网址和目标路径。",
          ),
        ),
      )
      .finally(() => wait(false));
  };
  function start(provider: Platform, a?: Account) {
    show("");
    token("");
    edit(
      a ?? {
        id: "",
        provider,
        label: "",
        serverUrl: {
          github: "https://github.com",
          gitlab: "https://gitlab.com",
          overleaf: "https://git.overleaf.com",
          generic: "",
          gitea: "",
        }[provider],
        host: "",
        username: provider === "overleaf" ? "git" : "",
        authMethod: "token",
        isDefault: false,
      },
    );
  }
  const closeDraft = () => {
    edit(undefined);
    token("");
  };
  const available = remotes.filter(
    ({ fetch }) => fetch && /^(https?|ssh):/.test(fetch.url),
  );
  return (
    <>
      <SettingsPage title={t("Forge & Accounts", "代码托管与账号")}>
        <SettingsCard
          title={t("Accounts", "账号")}
          actions={
            <Button size="sm" onClick={() => start("github")}>
              <Plus size={14} />
              {t("Add account", "添加账号")}
            </Button>
          }
        >
          {!accounts.length && (
            <SettingsRow label={t("No accounts yet", "暂无账号")} />
          )}
          {accounts.map((a) => (
            <SettingsRow
              key={a.id}
              label={
                <>
                  <span className="forge-row">
                    <StatusBadge kind="idle" label={a.provider} /> {a.label}{" "}
                    {a.isDefault && (
                      <Star size={13} aria-label={t("Default", "默认")} />
                    )}
                  </span>
                </>
              }
              description={
                <>
                  {a.username} · {a.host} ·{" "}
                  {a.hasSecret
                    ? {
                        keychain: "Keychain",
                        file: t("File", "文件"),
                        "secret-tool": "Secret Service",
                      }[a.secretBackend]
                    : t("Missing token", "缺少令牌")}
                </>
              }
            >
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (["overleaf", "generic"].includes(a.provider)) {
                    show("");
                    setUrl("");
                    test(a);
                  } else act(() => rpc.call("forge.test", { id: a.id }));
                }}
              >
                {t("Test connection", "测试连接")}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t("Edit", "编辑")}
                onClick={() => start(a.provider, a)}
              >
                <Pencil size={14} />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t("Delete", "删除")}
                onClick={() => remove(a.id)}
              >
                <Trash2 size={14} />
              </Button>
            </SettingsRow>
          ))}
        </SettingsCard>
        {draft && (
          <Dialog
            open
            dismissible={!busy}
            onClose={closeDraft}
            closeLabel={t("Close", "关闭")}
            title={
              draft.host
                ? t("Edit account", "编辑账号")
                : t("Add account", "添加账号")
            }
          >
            <div className="forge-form">
              <Select
                ariaLabel={t("Provider", "平台")}
                disabled={!!draft.host}
                value={draft.provider}
                options={platforms.map((value) => ({ value, label: value }))}
                onChange={(value) => start(value)}
              />
              <Field label={t("Label", "账号名称")}>
                <Input
                  placeholder={t("Label", "账号名称")}
                  value={draft.label}
                  onChange={(e) => edit({ ...draft, label: e.target.value })}
                />
              </Field>
              <Field label={t("Git server URL", "Git 服务器网址")}>
                <Input
                  disabled={!!draft.host}
                  placeholder={t("Git server URL", "Git 服务器网址")}
                  value={draft.serverUrl}
                  onChange={(e) =>
                    edit({ ...draft, serverUrl: e.target.value })
                  }
                />
              </Field>
              {draft.provider === "overleaf" && (
                <Field label={t("Web origin", "网页地址")}>
                  <Input
                    placeholder={t(
                      "Web origin · https://www.overleaf.com",
                      "网页地址 · https://www.overleaf.com",
                    )}
                    value={draft.webUrl ?? ""}
                    onChange={(e) => edit({ ...draft, webUrl: e.target.value })}
                  />
                </Field>
              )}
              <Field label={t("Username", "用户名")}>
                <Input
                  disabled={draft.provider === "overleaf"}
                  placeholder={t("Username", "用户名")}
                  value={draft.username}
                  onChange={(e) => edit({ ...draft, username: e.target.value })}
                />
              </Field>
              <Field label={t("Token or password", "令牌或密码")}>
                <Input
                  type="password"
                  autoComplete="new-password"
                  placeholder={t("Token or password", "令牌或密码")}
                  value={password}
                  onChange={(e) => token(e.target.value)}
                />
              </Field>
              <div className="forge-row">
                <Switch
                  ariaLabel={t("Default for host", "设为该主机默认账号")}
                  checked={draft.isDefault}
                  onChange={(isDefault) => edit({ ...draft, isDefault })}
                />
                {t("Default for host", "设为该主机默认账号")}
              </div>
              {message && <div role="alert">{message}</div>}
              <footer className="forge-row">
                <Button
                  variant="primary"
                  disabled={
                    busy ||
                    !draft.label ||
                    !draft.username ||
                    (!draft.host && !password)
                  }
                  onClick={() =>
                    act(async () => {
                      const saved = await rpc.call<{
                        id: string;
                        ticket: string;
                      }>("forge.save", { ...draft, replaceSecret: !!password });

                      if (password) {
                        const response = await fetch(
                          ctx.resourceUrl(
                            "/plugins/heph.forge/accounts/" +
                              saved.ticket +
                              "/secret",
                          ),
                          {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/octet-stream",
                            },
                            body: password,
                            redirect: "error",
                          },
                        );
                        if (!response.ok) {
                          await refresh();
                          throw Error();
                        }
                      }
                      edit(undefined);
                      token("");
                    })
                  }
                >
                  {t("Save", "保存")}
                </Button>
                <Button disabled={busy} onClick={closeDraft}>
                  {t("Cancel", "取消")}
                </Button>
              </footer>
            </div>
          </Dialog>
        )}
        <ConfirmDialog
          open={!!deleting}
          tone="danger"
          pending={busy}
          title={t("Delete account?", "删除账号？")}
          description={accounts.find((a) => a.id === deleting)?.label}
          confirmLabel={t("Delete", "删除")}
          cancelLabel={t("Cancel", "取消")}
          closeLabel={t("Close", "关闭")}
          onCancel={() => remove("")}
          onConfirm={() => {
            act(() => rpc.call("forge.delete", { id: deleting }));
            remove("");
          }}
        />
        {testing && (
          <Dialog
            open
            title={t("Test connection", "测试连接")}
            dismissible={!busy}
            closeLabel={t("Close", "关闭")}
            onClose={() => test(undefined)}
          >
            <div className="forge-form">
              <RepositoryInput ctx={ctx} url={url} setUrl={setUrl} />
              {message && <div role="alert">{message}</div>}
              <Button
                disabled={busy || !url}
                onClick={() =>
                  act(async () => {
                    await rpc.call("forge.test", {
                      id: testing.id,
                      url: normalize(url, testing),
                    });
                    test(undefined);
                  })
                }
              >
                {t("Test connection", "测试连接")}
              </Button>
            </div>
          </Dialog>
        )}
        <SettingsCard
          title={t("Workspace account bindings", "工作区账号绑定")}
          actions={<CloneButton ctx={ctx} />}
        >
          {!available.length && (
            <SettingsRow
              label={
                !scope.workspaceId
                  ? t("No workspace selected", "未选择工作区")
                  : t("No compatible remotes", "暂无可用远端")
              }
            />
          )}
          {available.map(
            ({ name, fetch }) =>
              fetch && (
                <SettingsRow key={name} label={name} description={fetch.url}>
                  <Select
                    disabled={busy}
                    value={
                      bindings.find(
                        (b) =>
                          b.workspaceId === scope.workspaceId &&
                          b.remoteIdentity === fetch.url,
                      )?.accountId ?? ""
                    }
                    onChange={(accountId) =>
                      act(() =>
                        rpc.call("forge.bind", {
                          workspaceId: scope.workspaceId,
                          remoteName: name,
                          remoteIdentity: fetch.url,
                          accountId,
                        }),
                      )
                    }
                    ariaLabel={name}
                    options={options(ctx, accounts, new URL(fetch.url).host)}
                  />
                </SettingsRow>
              ),
          )}
        </SettingsCard>
        {!draft && !testing && <div role="status">{busy ? "…" : message}</div>}
      </SettingsPage>
    </>
  );
}
function normalize(url: string, a?: Account) {
  if (
    a?.provider === "overleaf" ||
    (!a && /^https:\/\/(www\.|git\.)?overleaf\.com\//i.test(url))
  )
    return overleaf(url, a?.serverUrl, a?.webUrl || undefined).url;
  return https(url).href;
}

function options(ctx: Context, accounts: Account[], host?: string) {
  return [
    { value: "", label: locale(ctx)("Automatic", "自动选择") },
    ...accounts
      .filter((a) => !host || a.host === host)
      .map((a) => ({ value: a.id, label: a.label, description: a.host })),
  ];
}
function RepositoryInput({
  ctx,
  url,
  setUrl,
}: {
  ctx: Context;
  url: string;
  setUrl: (value: string) => void;
}) {
  const label = locale(ctx)(
    "HTTPS repository or Overleaf project URL",
    "HTTPS 仓库或 Overleaf 项目网址",
  );
  return (
    <Field label={label}>
      <Input
        placeholder={label}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
    </Field>
  );
}
export function CloneButton({
  ctx,
  compact = false,
}: {
  ctx: Context;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = locale(ctx)(
    "Clone repository / Overleaf project",
    "克隆仓库 / Overleaf 项目",
  );
  return (
    <>
      <Button
        title={label}
        aria-label={label}
        size={compact ? "icon-sm" : "sm"}
        variant={compact ? "ghost" : "secondary"}
        onClick={() => setOpen(true)}
      >
        <GitFork size={15} />
        {!compact && label}
      </Button>
      {open && (
        <CloneDialog ctx={ctx} title={label} close={() => setOpen(false)} />
      )}
    </>
  );
}
function CloneDialog({
  ctx,
  title,
  close,
}: {
  ctx: Context;
  title: string;
  close: () => void;
}) {
  const t = locale(ctx),
    rpc = ctx.rpc;
  const [url, setUrl] = useState(""),
    [dest, setDest] = useState(""),
    [id, choose] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  async function clone(accounts: Account[]) {
    wait(true);
    fail(false);
    try {
      const candidate =
        accounts.find((a) => a.id === id) ??
        accounts.find(
          (a) =>
            a.provider === "overleaf" &&
            a.webUrl &&
            https(a.webUrl).host === https(url).host,
        );
      const remote = normalize(url.trim(), candidate);
      const matches = accounts.filter((a) => a.host === new URL(remote).host);
      const accountId =
        id ||
        matches.find((a) => a.isDefault)?.id ||
        (matches.length === 1 ? matches[0].id : undefined);
      const { workspace } = await rpc.call<{
        workspace: { id: string };
      }>("worktree.clone", {
        url: remote,
        destination: dest,
        workspaceName: dest.split("/").filter(Boolean).pop(),
        accountId,
      });
      if (accountId)
        await rpc.call("forge.bind", {
          workspaceId: workspace.id,
          remoteName: "origin",
          remoteIdentity: remote,
          accountId,
        });
      await ctx.actions.invoke("workbench.hydrate");
      close();
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const [accounts, list] = useState<Account[]>();
  useEffect(() => {
    rpc
      .call<{ accounts: Account[] }>("forge.accounts")
      .then((r) => list(r.accounts))
      .catch(() => fail(true));
  }, []);
  const path = t("Absolute destination path", "目标绝对路径");
  return (
    <Dialog
      open
      title={title}
      dismissible={!busy}
      onClose={close}
      closeLabel={t("Close", "关闭")}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!accounts || !url.trim() || !dest.trim()}
            onClick={() => accounts && clone(accounts)}
          >
            {t("Clone", "克隆")}
          </Button>
        </>
      }
    >
      <div className="forge-form">
        <RepositoryInput ctx={ctx} url={url} setUrl={setUrl} />
        <Select
          ariaLabel={t("Account", "账号")}
          value={id}
          options={options(ctx, accounts ?? [])}
          onChange={choose}
        />
        <Field label={path}>
          <Input
            placeholder={path}
            value={dest}
            onChange={(e) => setDest(e.target.value)}
          />
        </Field>
        {error && (
          <div role="alert">
            {t(
              "Check the account, URL and destination.",
              "请检查账号、网址和目标路径。",
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
