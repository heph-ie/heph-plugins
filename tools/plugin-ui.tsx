import { createRoot } from "react-dom/client";
import { useSyncExternalStore, type ReactNode } from "react";
import type { HephClientContext as Context } from "@heph/plugin-sdk/client";
export type { Context };
export function mount(el: HTMLElement, node: ReactNode) {
  const root = createRoot(el);
  root.render(node);
  return () => queueMicrotask(() => root.unmount());
}
export function locale(ctx: Context) {
  return (en: string, zh: string) =>
    ctx.workbench.getSnapshot().locale === "zh-CN" ? zh : en;
}
export function useTarget(ctx: Context) {
  const w = ctx.workbench;
  useSyncExternalStore(w.subscribe, () => {
    const s = w.getSnapshot();
    return JSON.stringify([
      s.locale,
      s.activeWorkspaceId,
      s.activeThreadId,
      s.activeWorktreePath,
    ]);
  });
  const s = w.getSnapshot();
  return {
    workspaceId: s.activeWorkspaceId ?? "",
    threadId: s.activeThreadId ?? undefined,
    worktreePath: s.activeWorktreePath ?? undefined,
  };
}
