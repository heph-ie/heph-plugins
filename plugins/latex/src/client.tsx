import { encodeWorkspaceFileUri } from "@heph/plugin-sdk/client";
import {
  Button,
  ConfirmDialog,
  Input,
  Select,
  SettingsPage,
  SettingsCard,
  SettingsRow,
  StatusBadge,
  Field,
  EmptyState,
} from "@heph/ui";
import { Download, FileText, RefreshCw, Play, Square } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import {
  mount,
  locale,
  useTarget,
  type Context,
} from "../../../tools/plugin-ui";
import type { Detection, build } from "./tools";
import "./style.css";
type Target = { workspaceId: string; threadId?: string; file?: string };
type Job = { phase: string; log: string };
type Result = Awaited<ReturnType<typeof build>>;
const generations = new WeakMap<Context, number>();
export async function compile(
  ctx: Context,
  target: Target,
  jobId = crypto.randomUUID(),
  signal?: AbortSignal,
) {
  const p = { ...target };
  const generation = (generations.get(ctx) ?? 0) + 1;
  generations.set(ctx, generation);
  function current() {
    const s = ctx.workbench.getSnapshot();
    return (
      !signal?.aborted &&
      generations.get(ctx) === generation &&
      s.activeWorkspaceId === p.workspaceId &&
      (s.activeThreadId ?? undefined) === p.threadId
    );
  }
  try {
    const t = locale(ctx);
    if (!p?.workspaceId) throw Error("NO_WORKSPACE");
    const status = await ctx.rpc.call<Detection>("latex.detect");
    if (!current()) return;
    if (!status.ready) {
      ctx.inspector.openTab("latex");
      return;
    }
    const result = await ctx.rpc.call<Result>("latex.buildPdf", {
      ...p,
      jobId,
    });
    if (!current()) return;
    if (result.ok && result.pdfRelativePath) {
      const opened = ctx.inspector.openResource(
        encodeWorkspaceFileUri({ ...p, path: result.pdfRelativePath }),
      );
      ctx.toast.show({
        title: opened
          ? t("PDF built", "PDF 编译成功")
          : t("PDF built · Enable PDF Preview", "已编译，请启用 PDF 预览"),
        description: result.pdfRelativePath,
        tone: opened ? "done" : "info",
      });
    } else {
      ctx.inspector.openTab("latex");
      ctx.toast.show({
        title: t("Build failed", "编译失败"),
        tone: "fail",
        description:
          result.diagnostics[0]?.message ?? result.logExcerpt.slice(-250),
      });
    }
    return result;
  } catch (e) {
    if (current()) throw e;
  }
}
export function Setup({
  ctx,
  target,
  settings = false,
}: {
  ctx: Context;
  target: Target;
  settings?: boolean;
}) {
  const t = locale(ctx);
  const [tools, set] = useState<Detection>(),
    [job, update] = useState<Job>(),
    [ask, confirm] = useState(false),
    [file, choose] = useState(""),
    [result, show] = useState<Result>(),
    [active, building] = useState<{
      jobId: string;
      controller: AbortController;
    }>(),
    [misses, retry] = useState(0),
    [error, fail] = useState(false);
  const busy = !!active;
  const observation = useRef(0);
  function receive(j: Job) {
    observation.current++;
    update(j);
    retry(0);
    if (j.phase !== "running" && j.phase !== "idle") refresh();
  }
  function act<T>(name: string, p?: unknown, done?: (value: T) => void) {
    ctx.rpc
      .call<T>("latex." + name, p)
      .then(done)
      .catch(() => fail(true));
  }
  const refresh = () => act<Detection>("detect", {}, set);
  useEffect(refresh, []);
  useEffect(() => {
    if (job && job.phase !== "running") return;
    const generation = ++observation.current;
    const poll = () =>
      ctx.rpc.call<Job>("latex.installStatus", {}).then(
        (j) => {
          if (generation === observation.current) receive(j);
        },
        () => {
          if (generation === observation.current) retry((n) => n + 1);
        },
      );
    const timer = setTimeout(
      poll,
      misses ? Math.min(700 * 2 ** misses, 10000) : job ? 700 : 0,
    );
    return () => {
      clearTimeout(timer);
      observation.current++;
    };
  }, [job, misses]);
  const running = job?.phase === "running";
  const installLabel = t("Install TinyTeX + latexmk", "安装 TinyTeX + latexmk");
  const ready = tools?.ready;
  const badge = (
    <StatusBadge
      kind={
        running || busy
          ? "running"
          : ready
            ? "done"
            : tools
              ? "needs-you"
              : "idle"
      }
      label={
        running
          ? t("Installing…", "正在安装…")
          : busy
            ? t("Building…", "正在编译…")
            : ready
              ? t("Ready", "就绪")
              : tools
                ? t("Setup required", "需要配置")
                : t("Detecting…", "检测中…")
      }
    />
  );
  const engineLabel = t("Default engine", "默认引擎");
  const engine = (
    <div className="latex-row">
      <Select
        ariaLabel={engineLabel}
        size="sm"
        disabled={!tools || running || busy}
        value={tools?.engine ?? "pdflatex"}
        options={["pdflatex", "xelatex", "lualatex", "tectonic"].map(
          (value) => ({ value, label: value }),
        )}
        onChange={(engine) => act<Detection>("engine", { engine }, set)}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Re-detect", "重新检测")}
        title={t("Re-detect", "重新检测")}
        onClick={() => {
          fail(false);
          refresh();
        }}
      >
        <RefreshCw size={14} />
      </Button>
    </div>
  );
  const install =
    tools &&
    (running ? (
      <Button size="sm" onClick={() => act<Job>("cancelInstall", {}, receive)}>
        {t("Cancel install", "取消安装")}
      </Button>
    ) : (
      <Button
        size="sm"
        disabled={busy}
        variant={ready ? "secondary" : "primary"}
        onClick={() => confirm(true)}
      >
        <Download size={14} />
        {installLabel}
      </Button>
    ));
  const missing = tools && tools.missingTools.length > 0 && (
    <div className="latex-note">
      {t("Missing", "缺少")} · {tools.missingTools.join(", ")}
    </div>
  );
  const progress = job && job.phase !== "idle" && (
    <div role="status">
      {
        (
          {
            running: t("Installing…", "正在安装…"),
            done: t("Installed", "已安装"),
            failed: t("Installation failed", "安装失败"),
            cancelled: t("Cancelled", "已取消"),
          } as Record<string, string>
        )[job.phase]
      }
      {job.log && <pre className="latex-log">{job.log}</pre>}
    </div>
  );
  const canBuild = ready && target.workspaceId && !busy && !running;
  function buildPdf() {
    if (!canBuild) return;
    const jobId = crypto.randomUUID(),
      controller = new AbortController();
    building({ jobId, controller });
    fail(false);
    show(undefined);
    compile(
      ctx,
      { ...target, file: file || undefined },
      jobId,
      controller.signal,
    )
      .then(show)
      .catch(() => fail(true))
      .finally(() => building(undefined));
  }
  const main = t("Main document", "主文档");
  const input = (
    <Input
      aria-label={main}
      disabled={busy || !target.workspaceId}
      placeholder={t(
        "Auto-detect or enter a .tex path",
        "自动检测或输入 .tex 路径",
      )}
      value={file}
      onChange={(e) => choose(e.target.value)}
      onEnter={buildPdf}
    />
  );
  const button = busy ? (
    <Button
      onClick={() => {
        active.controller.abort();
        act("cancelBuild", { ...target, jobId: active.jobId });
      }}
    >
      <Square size={13} />
      {t("Cancel", "取消")}
    </Button>
  ) : (
    <Button variant="primary" disabled={!canBuild} onClick={buildPdf}>
      <Play size={14} />
      {t("Build PDF", "编译 PDF")}
    </Button>
  );
  const output = result ? (
    <div className="latex-output" role="status">
      <div className="latex-row">
        <StatusBadge
          kind={result.ok ? "done" : "failed"}
          label={result.ok ? t("Built", "编译成功") : t("Failed", "编译失败")}
        />
        {result.durationMs} ms
      </div>
      {result.pdfRelativePath}
      {result.diagnostics.map(({ file, line, message, severity }, i) => (
        <div
          key={i}
          className={severity === "error" ? "latex-error" : "latex-note"}
        >
          {file && file + ":" + line + " · "}
          {message}
        </div>
      ))}
      {result.logExcerpt && (
        <details open={!result.ok}>
          <summary>{t("Build log", "编译日志")}</summary>
          <pre className="latex-log">{result.logExcerpt}</pre>
        </details>
      )}
    </div>
  ) : (
    !busy &&
    !error && (
      <EmptyState
        icon={<FileText size={20} />}
        title={
          target.workspaceId
            ? t("No PDFs built yet", "尚未编译 PDF")
            : t("No workspace selected", "未选择工作区")
        }
      />
    )
  );
  const alert = misses ? (
    <div role="status">
      {t(
        "Installation status unavailable. Retrying…",
        "无法获取安装状态，正在重试…",
      )}
    </div>
  ) : (
    error && (
      <div className="latex-error" role="alert">
        {t(
          "Check the toolchain and main .tex path.",
          "请检查工具链和主文档路径。",
        )}
      </div>
    )
  );
  return (
    <>
      {settings ? (
        <SettingsPage title={t("LaTeX & TinyTeX", "LaTeX 与 TinyTeX")}>
          <SettingsCard title={t("Toolchain", "工具链")} actions={badge}>
            <SettingsRow label={engineLabel}>{engine}</SettingsRow>
            {tools && (
              <SettingsRow
                label={tools.platform}
                description={
                  <>
                    {Object.entries(tools.installedTools).map(([k, v]) => (
                      <div key={k}>
                        <code>{v}</code>
                      </div>
                    ))}
                    {missing}
                  </>
                }
              >
                {install}
              </SettingsRow>
            )}
          </SettingsCard>
          {progress}
          <SettingsCard title={t("Build LaTeX PDF", "编译 LaTeX PDF")}>
            <SettingsRow label={main} layout="stacked">
              <div className="latex-build">
                {input}
                {button}
              </div>
              {alert}
              {result && output}
            </SettingsRow>
          </SettingsCard>
        </SettingsPage>
      ) : (
        <div className="heph-latex">
          <header className="latex-row">
            {badge}
            {engine}
          </header>
          {!ready && missing}
          {(!ready || running) && install}
          {progress}
          <Field label={main}>{input}</Field>
          {button}
          {alert}
          {output}
        </div>
      )}
      <ConfirmDialog
        open={ask}
        title={installLabel}
        description={
          <>
            {t(
              "Download TinyTeX or add latexmk to the existing installation. Shell profiles stay unchanged.",
              "下载 TinyTeX 或为现有安装添加 latexmk。不会修改终端配置。",
            )}
            <br />
            <code className="latex-note">{tools?.destination}</code>
          </>
        }
        confirmLabel={t("Confirm installation", "确认安装")}
        cancelLabel={t("Cancel", "取消")}
        closeLabel={t("Close", "关闭")}
        onCancel={() => confirm(false)}
        onConfirm={() => {
          confirm(false);
          fail(false);
          act<Job>("installTinyTex", { confirmed: true }, receive);
        }}
      />
    </>
  );
}
export default function apply(ctx: Context) {
  const t = locale(ctx);
  function Panel({ settings = false }) {
    const target = useTarget(ctx);
    return (
      <Setup
        settings={settings}
        key={JSON.stringify(target)}
        ctx={ctx}
        target={target}
      />
    );
  }
  const shared = {
    title: t("LaTeX", "LaTeX 编译"),
    getLabel: () => locale(ctx)("LaTeX", "LaTeX 编译"),
    mount: (el: HTMLElement) => mount(el, <Panel />),
    iconMount: (el: HTMLElement) => mount(el, <FileText size={15} />),
  };
  ctx.ui.register("settingsPanel", {
    ...shared,
    id: "heph.latex.settings",
    mount: (el) => mount(el, <Panel settings />),
    getLabel: () => locale(ctx)("LaTeX & TinyTeX", "LaTeX 与 TinyTeX"),
    namespace: "heph.latex",
    pluginId: "heph.latex",
    title: t("LaTeX & TinyTeX", "LaTeX 与 TinyTeX"),
  });
  ctx.ui.register("inspectorTab", {
    ...shared,
    id: "heph.latex.panel",
    kind: "latex",
  });
  const action = (p?: unknown) => {
    const s = ctx.workbench.getSnapshot();
    return compile(
      ctx,
      (p ?? {
        workspaceId: s.activeWorkspaceId,
        threadId: s.activeThreadId ?? undefined,
      }) as Target,
    ).catch(() => {
      ctx.inspector.openTab("latex");
      ctx.toast.show({
        tone: "warn",
        title: t(
          "Select a workspace and main .tex file",
          "请选择工作区和主文档",
        ),
      });
    });
  };
  ctx.ui.register("command", {
    id: "heph.latex.build",
    label: t("Build LaTeX PDF", "编译 LaTeX PDF"),
    run: async () => {
      await action();
    },
  });
  return ctx.actions.register("heph.latex.buildPdf", action);
}
