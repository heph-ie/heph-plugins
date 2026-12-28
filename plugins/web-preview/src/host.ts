export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export interface ElementSelection {
  pageUrl: string;
  pageTitle?: string;
  tagName: string;
  selector: string;
  componentName?: string;
  source?: { file: string; line?: number; column?: number };
  htmlPreview?: string;
  styles?: Record<string, string>;
  screenshot?: Blob;
}

export interface ProfileMigrationResult {
  status: "completed" | "cancelled" | "unsupported";
  browser?: string;
  importedCount?: number;
}

export interface DesktopBrowserView {
  navigate(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  setVisible(visible: boolean): void;
  subscribe(listener: (state: BrowserState) => void): () => void;
  pickElement(): Promise<ElementSelection | null>;
  dispose(): void;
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
  requestProfileMigration(
    profileId: string,
    options?: { siteHost?: string },
  ): Promise<ProfileMigrationResult>;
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
    customHeader: boolean;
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
export interface Host {
  ui: { register<K extends keyof Slots>(kind: K, spec: Slots[K]): void };
  workbench: {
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
  actions: { invoke(name: string, payload: unknown): Promise<unknown> };
  resourceUrl(path: string): string;
  desktop?: { browser?: DesktopBrowserService };
  toast: { show(input: { title: string }): void };
}
export const tr = (ctx: Host, en: string, zh: string) =>
  ctx.workbench.getSnapshot().locale === "zh-CN" ? zh : en;
export function activeTarget(ctx: Host) {
  const { activeWorkspaceId, activeThreadId } = ctx.workbench.getSnapshot();
  return activeWorkspaceId && activeThreadId
    ? { workspaceId: activeWorkspaceId, threadId: activeThreadId }
    : undefined;
}
