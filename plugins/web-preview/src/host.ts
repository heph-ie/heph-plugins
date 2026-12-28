interface BrowserRequest {
  requestId?: string;
  navigationGeneration?: number;
}
export interface BrowserState extends BrowserRequest {
  status?: "mounting" | "ready" | "crashed" | "disposed";
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export interface ElementSelectionItem {
  tagName: string;
  selector: string;
  componentName?: string;
  source?: { file: string; line?: number; column?: number };
  htmlPreview?: string;
  styles?: Record<string, string>;
}
export interface ElementSelection extends ElementSelectionItem, BrowserRequest {
  pageUrl: string;
  pageTitle?: string;
  screenshot?: Blob;
  comment?: string;
  action?: "attach" | "send" | "copy";
  elements?: ElementSelectionItem[];
}
export interface PickElementOptions extends BrowserRequest {
  locale?: "en" | "zh-CN";
  theme?: "light" | "dark";
  canSend?: boolean;
}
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

export interface DesktopBrowserView {
  clearCookies?(): Promise<void>;
  navigate(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  setVisible(visible: boolean): void;
  subscribe(listener: (state: BrowserState) => void): () => void;
  pickElement(options?: PickElementOptions): Promise<ElementSelection | null>;
  cancelPickElement?(requestId?: string): void;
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
