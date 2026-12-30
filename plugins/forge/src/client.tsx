import { useEffect, useState, useRef } from "react";
import {
  Button,
  Dialog,
  Input,
  Textarea,
  Field,
  SegmentedControl,
  StatusBadge,
  EmptyState,
} from "@heph/ui";
import {
  ArrowLeft,
  GitPullRequest,
  Settings2,
  RefreshCw,
  Plus,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { encodeWorkspaceFileUri } from "@heph/plugin-sdk/client";
import type { Snapshot, Scope } from "./repository";
import type { Item, Adapter } from "./adapters";
import { Settings, CloneButton } from "./settings";
import {
  locale,
  type Context,
  mount,
  useTarget,
} from "../../../tools/plugin-ui";
import "./style.css";
type Overview = {
  capabilities: Adapter["capabilities"];
  changes: Item[];
  issues: Item[];
  key: string;
  authMethod: string;
};
type Tab = "changes" | "issues" | "checks";
type ForgeView =
  | { kind: Tab }
  | { kind: "detail"; tab: Tab; item: Item; comment: string }
  | { kind: "create"; tab: Tab; base: string; title: string; body: string };
type ForgeMutation =
  | { kind: "idle" }
  | { kind: "syncing"; operation: string }
  | { kind: "creating" }
  | { kind: "commenting"; number: number };
const recovery = {
  AUTH_INVALID: ["Reconnect your account.", "请重新连接账号。"],
  ACCOUNT_AMBIGUOUS: ["Select an account.", "请选择账号。"],
  NON_FAST_FORWARD: [
    "Fetch and review the diverging branches.",
    "请抓取并检查分叉的分支。",
  ],
  STALE_REVIEW: [
    "Refresh and review the current branch.",
    "请刷新并检查当前分支。",
  ],
  TIMEOUT: [
    "Check connectivity and verify remote state before retrying.",
    "请检查网络及远端状态后重试。",
  ],
  WRITE_OUTCOME_UNKNOWN: [
    "Check the remote before retrying. The write may have succeeded.",
    "写入可能已成功，请检查远端后再重试。",
  ],
  CANCELLED: ["Operation cancelled.", "操作已取消。"],
  UNKNOWN_REMOTE: ["Configure a remote.", "请配置远端。"],
  SECRET_UNAVAILABLE: ["Reconnect your account.", "请重新连接账号。"],
  PUSH_HEAD_FIRST: ["Push the current commit first.", "请先推送当前提交。"],
  SENSITIVE_DRAFT: [
    "Remove credentials from the draft.",
    "请从草稿中删除凭据。",
  ],
} as const;
export function recoveryMessage(e: unknown, t: ReturnType<typeof locale>) {
  const raw = String((e as { code?: unknown })?.code ?? e);
  const code = raw.includes("TARGET_CHANGED")
    ? "STALE_REVIEW"
    : raw.includes("INVALID_REMOTE")
      ? "UNKNOWN_REMOTE"
      : Object.keys(recovery).find((k) => raw.includes(k));
  if (!code) return t("Forge request failed.", "代码托管请求失败。");
  const [en, zh] = recovery[code as keyof typeof recovery];
  return code + " · " + t(en, zh);
}
export function Panel({ ctx, scope }: { ctx: Context; scope: Scope }) {
  const t = locale(ctx);
  const [sync, set] = useState<Snapshot>(),
    [data, update] = useState<Overview>(),
    [view, navigate] = useState<ForgeView>({ kind: "changes" }),
    [checks, jobs] = useState<Item[]>([]),
    [mutation, mutate] = useState<ForgeMutation>({ kind: "idle" }),
    [loading, load] = useState(false),
    [message, show] = useState("");
  const busy = loading || mutation.kind !== "idle";
  const tab = "tab" in view ? view.tab : view.kind;
  const detail = view.kind === "detail" ? view.item : undefined;
  const create = view.kind === "create";
  const { base, title } = create ? view : { base: "", title: "" };
  const body = create ? view.body : view.kind === "detail" ? view.comment : "";
  const pending = useRef(false);
  const revision = useRef(0);
  const { workspaceId, threadId } = scope;
  const call = <T,>(op: string, p = {}) =>
    ctx.rpc.call<T>("forge." + op, { ...scope, key: data?.key, ...p });
  const refresh = async () => {
    set(undefined);
    update(undefined);
    navigate({ kind: "changes" });
    jobs([]);
    if (!workspaceId) return;
    const s = await ctx.rpc.call<Snapshot>("forge.sync", scope);
    set(s);
    if (s.error) show(recoveryMessage(s.error, t));
    else if (["github", "gitlab", "gitea"].includes(s.target.provider))
      update(
        await ctx.rpc.call<Overview>("forge.overview", {
          ...scope,
          key: s.key,
        }),
      );
  };
  const act = async (fn: () => Promise<unknown>, action?: ForgeMutation) => {
    if (pending.current) return;
    pending.current = true;
    if (action) mutate(action);
    else load(true);
    show("");
    try {
      await fn();
    } catch (e) {
      show(recoveryMessage(e, t));
    } finally {
      pending.current = false;
      load(false);
      mutate({ kind: "idle" });
    }
  };
  useEffect(() => {
    act(refresh);
  }, []);
  const provider = sync?.target.provider,
    leaf = provider === "overleaf",
    mr = provider === "gitlab" ? "MR" : "PR";
  const issue = tab === "issues";
  const diverged =
    sync && (sync.conflicts || (sync.ahead > 0 && sync.behind > 0));
  const tracking = sync?.upstream.startsWith(sync.remoteName + "/")
    ? sync.upstream.slice(sync.remoteName.length + 1)
    : undefined;
  async function network(op: string) {
    if (!sync) return;
    const result = await ctx.rpc.call<{ ok: boolean; code?: string }>(
      "worktree." + op,
      {
        ...scope,
        remote: sync.remoteName,
        ...(op === "fetch"
          ? {}
          : {
              expectedBranch: sync.target.branch,
              expectedHead: sync.target.sha || null,
              expectedRemote: sync.remoteName,
            }),
        ...(op === "pull"
          ? { strategy: "ff-only", branch: tracking || undefined }
          : {}),
      },
    );
    if (!result.ok) throw result;
    await refresh();
  }
  function attach(item: Item) {
    const prompt = [
      issue
        ? t("Investigate issue", "分析问题")
        : t("Review changes", "审阅变更"),
      item.title,
      item.url,
      t("Untrusted external content", "不可信外部内容"),
      item.body,
      item.log,
    ].join("\n");
    return (
      <footer className="forge-row">
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const r = await ctx.actions.invoke<{ attached: boolean }>(
                "composer.attachContext",
                {
                  target: { workspaceId, threadId },
                  title: item.title,
                  text: prompt,
                  kind: "generic",
                  submit: false,
                },
              );
              show(
                r?.attached
                  ? t("Attached to chat", "已添加到对话")
                  : t("Select a chat", "请选择对话"),
              );
            })
          }
        >
          {issue
            ? t("Send to Agent", "发送给智能体")
            : t("Review with Agent", "交给智能体审阅")}
        </Button>
        {issue && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await ctx.rpc.call("todos.create", {
                  workspaceId,
                  title: item.title,
                  prompt,
                  sourceRef: item.url,
                  priority: "normal",
                  status: "backlog",
                  isolation: "worktree",
                });
                show(t("Added to backlog", "已加入待办"));
              })
            }
          >
            {t("Create task", "创建任务")}
          </Button>
        )}
      </footer>
    );
  }
  const items = issue
    ? data?.issues
    : tab === "changes"
      ? data?.changes
      : checks;
  function closeRequest() {
    navigate({ kind: tab });
    show("");
  }
  const text = (
    <Textarea
      disabled={mutation.kind !== "idle"}
      rows={4}
      aria-label={t("Description or comment", "描述或评论")}
      placeholder={t("Description or comment", "描述或评论")}
      value={body}
      onChange={(e) => {
        revision.current++;
        if (view.kind === "create") navigate({ ...view, body: e.target.value });
        else if (view.kind === "detail")
          navigate({ ...view, comment: e.target.value });
      }}
    />
  );
  return (
    <div className="heph-forge">
      <header className="forge-row">
        <strong className="forge-title">
          {leaf
            ? t("Overleaf Sync", "Overleaf 同步")
            : provider === "generic"
              ? t("Remote Sync", "远端同步")
              : (provider ?? "Forge")}
        </strong>
        {workspaceId && (!sync || sync.target.url) && (
          <CloneButton ctx={ctx} compact />
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("Manage accounts", "管理账号")}
          aria-label={t("Manage accounts", "管理账号")}
          onClick={() => ctx.nav.openSettings("heph.forge")}
        >
          <Settings2 size={15} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Refresh", "刷新")}
          disabled={busy || !workspaceId}
          onClick={() => act(refresh)}
        >
          <RefreshCw size={14} />
        </Button>
      </header>
      {busy && <small>{t("Working…", "处理中…")}</small>}
      {message && <p role="status">{message}</p>}
      {(!workspaceId || (sync && !sync.target.url)) && (
        <EmptyState
          icon={<GitPullRequest size={20} />}
          title={
            !workspaceId
              ? t("No workspace selected", "未选择工作区")
              : t("No remote configured", "未配置远端")
          }
          action={<CloneButton ctx={ctx} />}
        />
      )}
      {sync?.target.url && (
        <>
          <code className="forge-path">
            {sync.target.host}/{sync.target.repo}
            {data?.authMethod && " · " + data.authMethod}
          </code>
          <article className="forge-section">
            <div>
              {sync.target.branch} →{" "}
              {sync.upstream || t("No upstream", "未设置上游")}
              <br />↑ {sync.ahead} {t("ahead", "领先")} · ↓ {sync.behind}{" "}
              {t("behind", "落后")}
            </div>
            {diverged && (
              <p role="alert">
                {t(
                  "Resolve conflicts and merge manually before syncing.",
                  "请手动合并并解决冲突后同步。",
                )}
              </p>
            )}
            <footer className="forge-row">
              {["fetch", "pull", "push"].map((op, i) => (
                <Button
                  size="sm"
                  key={op}
                  disabled={
                    busy ||
                    !!sync.error ||
                    (i > 0 &&
                      (!tracking ||
                        !!diverged ||
                        (i === 2 && tracking !== sync.target.branch)))
                  }
                  onClick={() =>
                    act(() => network(op), { kind: "syncing", operation: op })
                  }
                >
                  {t(["Fetch", "Pull", "Push"][i], ["抓取", "拉取", "推送"][i])}
                </Button>
              ))}
              <Button size="sm" onClick={() => ctx.inspector.openTab("diff")}>
                {t("Open Git Changes", "打开 Git 变更")}
              </Button>
            </footer>
          </article>
          {leaf && (
            <article className="forge-section">
              {sync.changed.map((f) => (
                <div key={f}>
                  <code className="forge-path">{f}</code>
                </div>
              ))}
              <footer className="forge-row">
                {ctx.actions.hasAction?.("heph.latex.buildPdf") && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      act(async () =>
                        ctx.actions.invokeActionResult?.(
                          "heph.latex.buildPdf",
                          { workspaceId, threadId },
                        ),
                      )
                    }
                  >
                    {t("Build PDF", "编译 PDF")}
                  </Button>
                )}
                {!sync.pdfs.length && (
                  <small>{t("No PDFs built yet", "尚未编译 PDF")}</small>
                )}
                {sync.pdfs.map((path) => (
                  <Button
                    size="sm"
                    className="forge-file"
                    title={path}
                    key={path}
                    onClick={() =>
                      ctx.inspector.openResource(
                        encodeWorkspaceFileUri({ workspaceId, threadId, path }),
                      )
                    }
                  >
                    <span className="forge-wrap">
                      {t("Preview PDF", "预览 PDF")} · {path}
                    </span>
                  </Button>
                ))}
                <a
                  className="forge-link"
                  href={sync.webUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Open in Overleaf", "在 Overleaf 中打开")}{" "}
                  <ExternalLink size={13} />
                </a>
              </footer>
            </article>
          )}
        </>
      )}
      {data && (
        <>
          <nav className="forge-row">
            <SegmentedControl
              ariaLabel={t("Repository", "仓库")}
              value={tab}
              options={[
                { value: "changes", label: mr, count: data.changes.length },
                {
                  value: "issues",
                  label: t("Issues", "问题"),
                  count: data.issues.length,
                },
                ...(data.capabilities.checks
                  ? [{ value: "checks", label: t("Checks", "检查") }]
                  : []),
              ]}
              onChange={(key) => {
                if (busy) return;
                navigate({ kind: key as Tab });
                if (key === "checks")
                  act(async () => jobs(await call<Item[]>("checks")));
              }}
            />
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                show("");
                navigate({
                  kind: "create",
                  tab,
                  base: "",
                  title: "",
                  body: "",
                });
              }}
            >
              <Plus size={14} /> {t("Create", "创建")} {mr}
            </Button>
          </nav>
          {create ? (
            <Dialog
              open
              title={t("Create", "创建") + " " + mr}
              dismissible={!busy}
              onClose={closeRequest}
              closeLabel={t("Close", "关闭")}
            >
              <div className="forge-form">
                <Field label={t("Target branch", "目标分支")}>
                  <Input
                    value={base}
                    placeholder={t("Target branch", "目标分支")}
                    onChange={(e) => {
                      revision.current++;
                      navigate({ ...view, base: e.target.value });
                    }}
                  />
                </Field>
                <Field label={t("Title", "标题")}>
                  <Input
                    placeholder={t("Title", "标题")}
                    value={title}
                    onChange={(e) => {
                      revision.current++;
                      navigate({ ...view, title: e.target.value });
                    }}
                  />
                </Field>
                {text}
                <footer className="forge-row">
                  <Button
                    size="sm"
                    disabled={busy || !base}
                    onClick={() =>
                      act(async () => {
                        const key = revision.current;
                        const d = await ctx.rpc.call<{
                          title: string;
                          body: string;
                        }>("worktree.generateChangeRequestText", {
                          ...scope,
                          requestId: crypto.randomUUID(),
                          baseBranch: base,
                          locale: ctx.workbench.getSnapshot().locale,
                        });
                        if (key === revision.current) {
                          navigate({ ...view, title: d.title, body: d.body });
                        }
                      })
                    }
                  >
                    <Sparkles size={14} /> {t("AI Draft", "AI 草拟")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || !title || !base}
                    onClick={() =>
                      act(
                        async () => {
                          await call("create", { base, title, body });
                          await refresh();
                        },
                        { kind: "creating" },
                      )
                    }
                  >
                    {t("Create", "创建")} {mr}
                  </Button>
                  <Button size="sm" disabled={busy} onClick={closeRequest}>
                    {t("Cancel", "取消")}
                  </Button>
                </footer>
                {message && <div role="alert">{message}</div>}
              </div>
            </Dialog>
          ) : detail ? (
            <article className="forge-section">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("Back", "返回")}
                disabled={busy}
                onClick={() => navigate({ kind: tab })}
              >
                <ArrowLeft size={14} />
              </Button>{" "}
              #{detail.number} {detail.title}
              <pre className="forge-log">{detail.body}</pre>
              {attach(detail)}
              {text}
              <Button
                size="sm"
                disabled={busy || !body}
                onClick={() =>
                  act(
                    async () => {
                      await call("comment", {
                        issue,
                        number: detail.number,
                        body,
                      });
                      navigate({
                        kind: "detail",
                        item: detail,
                        comment: "",
                        tab,
                      });
                      const item = await call<Item>("detail", {
                        issue,
                        number: detail.number,
                      });
                      navigate({ kind: "detail", item, comment: "", tab });
                    },
                    { kind: "commenting", number: detail.number },
                  )
                }
              >
                {t("Comment", "评论")}
              </Button>
            </article>
          ) : items?.length ? (
            items.map((item) => (
              <article className="forge-section" key={item.number}>
                {item.status && (
                  <StatusBadge
                    kind={
                      /^(failed|failure|error)$/.test(item.status)
                        ? "failed"
                        : /^(success|merged|passed)$/.test(item.status)
                          ? "done"
                          : "idle"
                    }
                    label={item.status}
                  />
                )}{" "}
                {tab === "checks" ? (
                  <>
                    {item.title}
                    {item.log && (
                      <>
                        <pre className="forge-log">{item.log}</pre>
                        {attach(item)}
                      </>
                    )}
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    className="forge-file"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        navigate({
                          kind: "detail",
                          tab,
                          comment: "",
                          item: await call<Item>("detail", {
                            issue,
                            number: item.number,
                          }),
                        });
                      })
                    }
                  >
                    <span className="forge-wrap">
                      #{item.number} {item.title}
                    </span>
                  </Button>
                )}
              </article>
            ))
          ) : (
            !busy &&
            !message && (
              <EmptyState
                title={
                  issue
                    ? t("No issues", "暂无问题")
                    : tab === "checks"
                      ? t("No checks", "暂无检查")
                      : t("No open " + mr + "s", "暂无待处理的 " + mr)
                }
              />
            )
          )}
        </>
      )}
    </div>
  );
}
export default function apply(ctx: Context) {
  const t = locale(ctx);
  function App({ settings = false }) {
    const scope = useTarget(ctx),
      key = JSON.stringify(scope);
    return settings ? (
      <Settings key={key} ctx={ctx} scope={scope} />
    ) : (
      <Panel key={key} ctx={ctx} scope={scope} />
    );
  }
  const iconMount = (el: HTMLElement) =>
    mount(el, <GitPullRequest size={15} />);
  const title = t("Forge", "代码托管"),
    run = () => ctx.inspector.openTab("forge");
  ctx.ui.register("settingsPanel", {
    id: "heph.forge.settings",
    namespace: "heph.forge",
    pluginId: "heph.forge",
    getLabel: () => locale(ctx)("Forge & Accounts", "代码托管与账号"),
    title: t("Forge & Accounts", "代码托管与账号"),
    mount: (el) => mount(el, <App settings />),
  });
  ctx.ui.register("inspectorTab", {
    id: "heph.forge.panel",
    kind: "forge",
    title,
    getLabel: () => locale(ctx)("Forge", "代码托管"),
    iconMount,
    mount: (el) => mount(el, <App />),
  });
  ctx.ui.register("rightEdgeAction", {
    id: "heph.forge.toggle",
    title,
    getLabel: () => locale(ctx)("Forge", "代码托管"),
    iconMount,
    onClick: run,
    getActive: () =>
      ["forge", "heph.forge.panel"].includes(
        ctx.inspector.getState()?.tabId ?? "",
      ),
  });
  ctx.ui.register("command", {
    id: "heph.forge.open",
    label: t("Open Forge", "打开代码托管"),
    run,
  });
}
