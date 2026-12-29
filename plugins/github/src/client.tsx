import type {
  HephClientContext as Context,
  ReadonlyWorkbenchSnapshot as Snapshot,
} from "@heph/plugin-sdk/client";
import { useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { GitPullRequest } from "lucide-react";
import { GitHubPanel, summary, type Scope } from "./GitHubPanel";
import type { Overview } from "./gh";
import "./github.css";

function mount(el: HTMLElement, node: ReactNode) {
  const root = createRoot(el);
  root.render(node);
  return () => queueMicrotask(() => root.unmount());
}
function scope(s: Snapshot): Scope {
  return {
    workspaceId: s.activeWorkspaceId ?? "",
    threadId: s.activeThreadId ?? undefined,
    worktreePath: s.activeWorktreePath ?? undefined,
  };
}
const key = (s: Snapshot) => JSON.stringify(scope(s));
const id = "heph.github.panel";
export default function apply(ctx: Context) {
  const { workbench, inspector, ui } = ctx;
  const visible = (s: Snapshot) => !!s.activeWorkspaceId;
  const active = () =>
    [id, "github"].includes(inspector.getState()?.tabId ?? "");
  const open = () => {
    if (visible(workbench.getSnapshot())) inspector.openTab("github");
  };
  const iconMount = (el: HTMLElement) =>
    mount(el, <GitPullRequest size={15} />);
  let current = "",
    failing = false,
    loadedAt = 0;
  let request: Promise<Overview> | undefined;
  function load(target: Scope, refresh = false) {
    const k = JSON.stringify(target);
    if (current === k && request && !refresh && Date.now() - loadedAt < 60000)
      return request;
    loadedAt = Date.now();
    current = k;
    failing = false;
    const pending = ctx.rpc.call<Overview>("github.overview", target);
    request = pending;
    pending.then(
      (data) => {
        if (request === pending)
          failing =
            data.status === "ready" &&
            summary(data.linkedPr?.checks) === "fail";
      },
      () => {
        if (request === pending) request = undefined;
      },
    );
    return pending;
  }
  function observe() {
    const snapshot = workbench.getSnapshot();
    if (key(snapshot) === current) return;
    if (visible(snapshot)) void load(scope(snapshot));
    else {
      current = "";
      request = undefined;
      failing = false;
    }
  }
  workbench.subscribe(observe);
  observe();
  function Panel() {
    useSyncExternalStore(workbench.subscribe, () =>
      JSON.stringify([
        key(workbench.getSnapshot()),
        workbench.getSnapshot().locale,
      ]),
    );
    const snapshot = workbench.getSnapshot();
    return visible(snapshot) ? (
      <GitHubPanel
        key={key(snapshot)}
        ctx={ctx}
        target={scope(snapshot)}
        zh={snapshot.locale === "zh-CN"}
        load={load}
      />
    ) : null;
  }
  ui.register("inspectorTab", {
    id,
    kind: "github",
    title: "GitHub",
    order: 55,
    iconMount,
    isVisible: visible,
    hasDot: (s) => current === key(s) && failing,
    mount: (el) => mount(el, <Panel />),
  });
  ui.register("rightEdgeAction", {
    id: "heph.github.toggle",
    title: "GitHub",
    iconMount,
    isVisible: visible,
    getActive: active,
    onClick: () => (active() ? inspector.close() : open()),
  });
  const label = () =>
    workbench.getSnapshot().locale === "zh-CN"
      ? "打开 GitHub PR 与 Issue"
      : "Open GitHub PRs & Issues";
  ui.register("command", {
    id: "heph.github.open",
    get label() {
      return label();
    },
    when: visible,
    run: open,
  });
}
