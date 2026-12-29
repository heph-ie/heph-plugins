import type { DesktopBrowserView } from "@heph/plugin-sdk/client";
export type {
  DesktopBrowserView,
  BrowserState,
  ElementSelectionItem,
  ElementSelection,
} from "@heph/plugin-sdk/client";

export interface Attachment {
  target?: Target;
  kind?: "element" | "pdf" | "file" | "generic";
  title: string;
  subtitle?: string;
  note?: string;
  text: string;
  files?: File[];
  submit?: boolean;
}

export interface DesktopBrowserService {
  mount(
    container: HTMLElement,
    options?: {
      profileId?: string;
      persistent?: boolean;
      userAgentMode?: "default" | "chromium";
    },
  ): Promise<DesktopBrowserView>;
  clearProfile(profileId: string): Promise<void>;
}
export type Params = Record<string, unknown>;
export type Target = { workspaceId: string; threadId?: string };
export type Preview = Target & {
  path: string;
  file: { content?: string; previewUrl?: string; truncated?: boolean };
};
type Mount<T> = (el: HTMLElement, arg: T) => () => void;
type Slots = {
  filePreviewer: {
    id: string;
    patterns: string[];
    priority: "extension";
    mount: Mount<Preview>;
  };
  inspectorTab: {
    id: string;
    kind: string;
    title: string;
    getLabel: () => string;
    patterns: string[];
    keepAlive: boolean;
    customHeader?: boolean;
    order: number;
    iconMount: (el: HTMLElement) => () => void;
    mount: Mount<Params | undefined>;
  };
  command: {
    id: string;
    label: string;
    getLabel: () => string;
    run: () => void;
  };
};
interface ActionCapabilities {
  invokeActionResult?(
    name: string,
    payload: unknown,
  ): Promise<
    | { status: "ok"; value: unknown }
    | { status: "unsupported" | "failed" | "rejected" }
  >;
}
export interface Host extends ActionCapabilities {
  ui: { register<K extends keyof Slots>(kind: K, spec: Slots[K]): void };
  ws?: { open(path: string): WebSocket };
  workbench: {
    subscribe?(listener: () => void): () => void;
    getSnapshot(): {
      locale: string;
      activeWorkspaceId: string | null;
      activeThreadId: string | null;
    };
  };
  inspector: {
    subscribe(fn: () => void): () => void;
    getState(): { tabId: string; params?: Params } | null;
    openTab(id: string, params?: Params): void;
  };
  actions: ActionCapabilities & {
    invoke(
      name: "composer.attachContext",
      payload: Attachment,
    ): Promise<{ attached: boolean; submitted?: boolean } | undefined>;
    invoke(
      name: "composer.insertText",
      payload: { text: string },
    ): Promise<{ inserted: boolean } | undefined>;
  };
  resourceUrl(path: string): string;
  desktop?: { browser?: DesktopBrowserService };
  toast: { show(input: { title: string }): void };
}
export const tr = (ctx: Host, en: string, zh: string) =>
  ctx.workbench.getSnapshot().locale === "zh-CN" ? zh : en;
export function activeTarget(ctx: Host) {
  const { activeWorkspaceId, activeThreadId } = ctx.workbench.getSnapshot();
  return activeWorkspaceId
    ? { workspaceId: activeWorkspaceId, threadId: activeThreadId || undefined }
    : undefined;
}
