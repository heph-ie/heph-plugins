import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  MousePointerClick,
  MoreHorizontal,
  Check,
  Globe,
  ExternalLink,
  Trash2,
} from "lucide-react";
import {
  activeTarget,
  tr,
  type Host,
  type Params,
  type DesktopBrowserView,
  type BrowserState,
} from "./host";
import { pageAddress } from "./page-address";
import { registerTab, type Grant, type Transport } from "./client-bridge";

import { handoff } from "./handoff";

const storageKey = "heph.web-preview.recents";
function readRecent(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(data))
      return [
        ...new Set(
          data
            .filter((x) => typeof x === "string" && /^https?:\/\//i.test(x))
            .map((x) => normalize(x))
            .filter(Boolean)
            .map(pageAddress),
        ),
      ].slice(0, 6);
  } catch {
    /* Storage can be disabled. */
  }
  return [];
}
function saveRecent(items: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(items));
  } catch {
    /* Keep the session list in memory. */
  }
}

export function normalize(raw: string, onSelf?: () => void) {
  let value = raw.trim();
  if (!value || /[\x00-\x20\\]/.test(value)) return "";
  if (!/^https?:\/\//i.test(value)) {
    if (
      /^[a-z][\w+.-]*:/i.test(value) &&
      !/^(localhost|[\w-]+(?:\.[\w-]+)+):\d+([/?#]|$)/i.test(value)
    )
      return "";
    if (!/^[\w\p{L}\[]/u.test(value)) return "";
    value =
      (/^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(value)
        ? "http://"
        : "https://") + value;
  }
  try {
    const url = new URL(value);
    if (url.origin === window.location.origin) {
      onSelf?.();
      return "";
    }
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}
function address(p?: Params) {
  if (typeof p?.url === "string") return p.url;
  if (typeof p?.uri === "string" && p.uri.startsWith("heph://url/")) {
    try {
      return decodeURIComponent(p.uri.slice(11));
    } catch {
      return "";
    }
  }
}
function watchVisibility(el: HTMLElement, view: DesktopBrowserView) {
  let visible: boolean | undefined;
  function check() {
    const r = el.getBoundingClientRect();
    const covered = Array.from(
      document.querySelectorAll(
        "dialog[open],[role=dialog],[role=menu],[aria-modal=true],[data-radix-popper-content-wrapper]",
      ),
    ).some((node) => {
      if (node.contains(el)) return false;
      const b = node.getBoundingClientRect();
      return (
        b.width &&
        b.height &&
        b.left < r.right &&
        b.right > r.left &&
        b.top < r.bottom &&
        b.bottom > r.top
      );
    });
    const top = document.elementFromPoint?.(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    const next =
      !document.hidden &&
      !!r.width &&
      !!r.height &&
      !covered &&
      (!top || el.contains(top));
    if (next !== visible) view.setVisible((visible = next));
  }
  check();
  const timer = setInterval(check, 120);
  return () => {
    clearInterval(timer);
    view.setVisible(false);
  };
}
export function WebPreviewPanel({
  ctx,
  params,
}: {
  ctx: Host;
  params?: Params;
}) {
  const browser = ctx.desktop?.browser;
  const container = useRef<HTMLDivElement>(null);
  const current = useRef("");
  const [url, setUrl] = useState("");
  const [draft, edit] = useState("");
  // Keep display stable so switching profiles does not replay inspector params.
  const ephemeral = useRef(false);
  const [profileId, profile] = useState("default");
  const [view, setView] = useState<DesktopBrowserView>();
  const [state, update] = useState<BrowserState>();
  const [picking, pick] = useState(false);
  const [focused, focus] = useState(false);
  const [menu, setMenu] = useState<false | "more" | "share">(false);
  const tab = useRef<ReturnType<typeof registerTab>>(undefined);
  const [grant, setGrant] = useState<Grant>({ kind: "none" });
  const [transport, setTransport] = useState<Transport>("connecting");
  const [published, setPublished] = useState<number>();
  const [shareable, setShareable] = useState(false);
  const overflow = useRef<HTMLDivElement>(null);
  const [recent, setRecent] = useState(readRecent);
  const navigation = useRef<number | undefined>(undefined);
  const request = useRef<string | undefined>(undefined);
  const cancel = useCallback(() => {
    const id = request.current;
    request.current = undefined;
    if (id) live.current?.cancelPickElement?.(id);
    pick(false);
  }, []);

  useEffect(() => {
    saveRecent(recent);
  }, [recent]);
  useLayoutEffect(() => {
    if (!view || view !== live.current) return;
    if (!url || menu) {
      view.setVisible(false);
      return;
    }
    return watchVisibility(container.current!, view);
  }, [view, !!url, menu, profileId, browser]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (!overflow.current?.contains(e.target as Node)) setMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.stopPropagation();
        setMenu(false);
        overflow.current
          ?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')
          ?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("click", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menu]);
  const [history, record] = useState({ items: [] as string[], index: -1 });
  const [revision, reload] = useState(0);
  const [loading, load] = useState(false);
  const [stopped, stop] = useState(false);
  const live = useRef<DesktopBrowserView | undefined>(undefined);
  const fail = useCallback(
    () =>
      ctx.toast.show({
        title: tr(ctx, "Web Preview action failed", "网页预览操作失败"),
      }),
    [ctx],
  );
  const display = useCallback((value: string) => {
    current.current = value;
    setUrl(value);
    if (!ephemeral.current) {
      const item = pageAddress(value);
      setRecent((items) =>
        [item, ...items.filter((x) => x !== item)].slice(0, 6),
      );
    }
    edit(value);
  }, []);
  const go = useCallback(
    (raw: string, index?: number) => {
      let self = false;
      const value = normalize(raw, () => {
        self = true;
      });
      if (!value) {
        ctx.toast.show({
          title: self
            ? tr(
                ctx,
                "The workbench cannot preview its own origin",
                "工作台无法预览与自身同源的网址",
              )
            : tr(
                ctx,
                "Enter an HTTP or HTTPS URL",
                "请输入 HTTP 或 HTTPS 网址",
              ),
        });
        return;
      }
      cancel();
      display(value);
      if (browser) {
        live.current?.navigate(value).catch(fail);
        return;
      }
      record((h) =>
        index === undefined
          ? {
              items: [...h.items.slice(0, h.index + 1), value],
              index: h.index + 1,
            }
          : { ...h, index },
      );
      stop(false);
      load(true);
      reload((n) => n + 1);
    },
    [browser, display, fail, ctx, cancel],
  );
  useEffect(() => {
    function sync(initial?: Params) {
      const state = ctx.inspector.getState();
      const raw =
        address(
          state && ["browser", "heph.web-preview.browser"].includes(state.tabId)
            ? state.params
            : undefined,
        ) ?? address(initial);
      if (raw) go(raw);
    }
    sync(params);
    return ctx.inspector.subscribe(() => {
      cancel();
      sync();
    });
  }, [ctx, params, go, cancel]);
  useEffect(() => {
    if (!browser) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    browser
      .mount(container.current!, {
        profileId,
        persistent: profileId !== "ephemeral",
        userAgentMode: "chromium",
      })
      .then((v) => {
        if (disposed) {
          v.dispose();
          return;
        }
        live.current = v;
        setView(v);
        v.setVisible(false);
        const initial = current.current;
        tab.current = registerTab(
          ctx,
          v,
          (mode, available, status, revision) => {
            setGrant(mode);
            setTransport(status);
            setPublished(revision);
            setShareable(available);
            if (mode.kind === "none")
              setMenu((current) => (current === "share" ? false : current));
          },
        );
        const unsubscribe = v.subscribe((s) => {
          if (disposed) return;
          tab.current?.update(s);
          if (
            s.navigationGeneration !== navigation.current ||
            s.status === "crashed" ||
            s.status === "disposed" ||
            (s.url && s.url !== current.current)
          )
            cancel();
          navigation.current = s.navigationGeneration;
          update(s);
          const next = /^https?:\/\//i.test(s.url) ? normalize(s.url) : "";
          if (next && next !== current.current) display(next);
        });
        cleanup = () => {
          tab.current?.dispose();
          tab.current = undefined;
          setGrant({ kind: "none" });
          setShareable(false);
          setMenu(false);
          unsubscribe();
          v.dispose();
        };
        if (initial) void v.navigate(initial).catch(fail);
      })
      .catch(fail);
    return () => {
      disposed = true;
      cancel();
      navigation.current = undefined;
      live.current = undefined;
      cleanup?.();
      setView(undefined);
      update(undefined);
    };
  }, [browser, profileId, display, fail, cancel, ctx]);
  async function select() {
    if (!view || live.current !== view) return;
    if (picking) return cancel();
    const requestId = crypto.randomUUID();
    request.current = requestId;
    // The mounted view object identifies this profile's native view.
    const viewId = view;
    const navigationGeneration = navigation.current;
    const currentRequest = () =>
      request.current === requestId &&
      live.current === viewId &&
      navigation.current === navigationGeneration;
    const target = activeTarget(ctx);
    const locale =
      ctx.workbench.getSnapshot().locale === "zh-CN" ? "zh-CN" : "en";
    const root = document.documentElement;
    const theme =
      root.classList.contains("dark") ||
      root.dataset.theme === "dark" ||
      window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    pick(true);
    try {
      const selection = await view.pickElement({
        requestId,
        navigationGeneration,
        locale,
        theme,
        canSend: Boolean(target?.threadId),
      });
      if (
        !selection ||
        !currentRequest() ||
        (selection.requestId !== undefined &&
          selection.requestId !== requestId) ||
        (selection.navigationGeneration !== undefined &&
          navigationGeneration !== undefined &&
          selection.navigationGeneration !== navigationGeneration)
      )
        return;
      pick(false);
      await handoff(ctx, target, selection, locale, currentRequest);
    } catch {
      if (currentRequest()) fail();
    } finally {
      if (currentRequest()) {
        request.current = undefined;
        pick(false);
      }
    }
  }
  function move(delta: number) {
    const index = history.index + delta;
    if (browser) void (delta < 0 ? view?.back() : view?.forward())?.catch(fail);
    else go(history.items[index], index);
  }
  const t = (en: string, zh: string) => tr(ctx, en, zh);
  const shared = grant.kind !== "none";
  const actions = grant.kind === "actions";
  const shareLabel = shared
    ? transport === "offline"
      ? t("Offline", "未连接")
      : transport !== "online" || published !== grant.revision
        ? t("Reconnecting…", "重连中…")
        : t("Shared", "已共享")
    : t("Share with agents", "共享给智能体");
  const busy = browser ? state?.loading : loading;
  const external = t("Open externally", "在外部浏览器打开");
  const openExternal = () => window.open(url, "_blank", "noopener,noreferrer");
  const pickLabel = picking
    ? t("Cancel picking (Esc)", "取消拾取 (Esc)")
    : t("Pick element", "拾取元素");
  return (
    <div className="hwp">
      <header>
        <div className="hwp-nav">
          <button
            title={t("Back", "后退")}
            disabled={browser ? !state?.canGoBack : history.index < 1}
            onClick={() => move(-1)}
          >
            <ArrowLeft />
          </button>
          <button
            title={t("Forward", "前进")}
            disabled={
              browser
                ? !state?.canGoForward
                : history.index + 1 >= history.items.length
            }
            onClick={() => move(1)}
          >
            <ArrowRight />
          </button>
          <button
            title={busy ? t("Stop", "停止") : t("Reload", "重新加载")}
            disabled={!url}
            onClick={() => {
              if (browser) (busy ? view?.stop() : view?.reload())?.catch(fail);
              else if (busy) {
                stop(true);
                load(false);
              } else go(url, history.index);
            }}
          >
            {busy ? <X /> : <RotateCw />}
          </button>
        </div>
        <div className="hwp-address">
          <input
            aria-label="URL"
            title={state?.title}
            placeholder="localhost:3000"
            value={draft}
            onFocus={(e) => {
              focus(true);
              e.currentTarget.select();
            }}
            onBlur={() => focus(false)}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                e.key === "Process"
              )
                return;
              if (e.key === "Escape") {
                edit(url);
                e.currentTarget.blur();
              }
              if (e.key === "Enter") {
                go(draft);
                e.currentTarget.blur();
              }
            }}
          />
          {url && !focused && (
            <button title={external} onClick={openExternal}>
              <ExternalLink />
            </button>
          )}
        </div>
        {browser && (
          <button
            title={pickLabel}
            aria-label={pickLabel}
            aria-pressed={picking}
            disabled={!view || !url}
            onClick={select}
          >
            <MousePointerClick />
          </button>
        )}
        <div className="hwp-overflow" ref={overflow}>
          {shareable && (
            <button
              className="hwp-share"
              title={shareLabel}
              aria-label={shareLabel}
              aria-pressed={shared}
              aria-haspopup={shared ? "menu" : undefined}
              aria-expanded={shared ? menu === "share" : undefined}
              onClick={() => {
                if (shared) setMenu(menu === "share" ? false : "share");
                else {
                  setMenu(false);
                  tab.current?.share("read");
                }
              }}
            >
              {shared ? shareLabel : t("Share", "共享")}
            </button>
          )}
          {menu === "share" && shared && (
            <div role="menu" aria-label={shareLabel}>
              <button
                role="menuitemcheckbox"
                aria-checked={actions}
                onClick={() => tab.current?.share(actions ? "read" : "actions")}
              >
                {actions ? <Check /> : <span />}
                {t("Allow actions", "允许操作")}
              </button>
              <button
                role="menuitem"
                onClick={() => tab.current?.share("none")}
              >
                <X />
                {t("Stop sharing", "停止共享")}
              </button>
            </div>
          )}
          <button
            title={t("More", "更多")}
            aria-haspopup="menu"
            aria-expanded={menu === "more"}
            onClick={() => setMenu(menu === "more" ? false : "more")}
          >
            <MoreHorizontal />
          </button>
          {menu === "more" && (
            <div
              role="menu"
              onClick={(e) => {
                if ((e.target as Element).closest("button")) setMenu(false);
              }}
            >
              {browser && (
                <>
                  <div className="hwp-caption">{t("Profile", "配置文件")}</div>
                  {Object.entries({
                    default: t("Default", "默认"),
                    work: t("Work", "工作"),
                    ephemeral: t("Ephemeral", "无痕"),
                  }).map(([id, label]) => (
                    <button
                      role="menuitemradio"
                      aria-checked={profileId === id}
                      key={id}
                      onClick={() => {
                        if (profileId === "ephemeral" && id !== profileId) {
                          current.current = "";
                          setUrl("");
                          edit("");
                        }
                        if (profileId !== id) cancel();
                        ephemeral.current = id === "ephemeral";
                        profile(id);
                      }}
                    >
                      {profileId === id ? <Check /> : <span />}
                      {label}
                    </button>
                  ))}
                  <hr />
                  <button
                    role="menuitem"
                    onClick={() =>
                      (view?.clearCookies
                        ? view.clearCookies()
                        : browser.clearProfile(profileId)
                      )
                        .then(() =>
                          ctx.toast.show({
                            title: t("Cookies cleared", "已清空 Cookie"),
                          }),
                        )
                        .catch(fail)
                    }
                  >
                    <Trash2 />
                    {t("Clear cookies", "清空 Cookie")}
                  </button>
                </>
              )}
              <button role="menuitem" disabled={!url} onClick={openExternal}>
                <ExternalLink />
                {external}
              </button>
            </div>
          )}
        </div>
      </header>
      {!url && (
        <div className="hwp-empty">
          <div>
            <div className="hwp-globe">
              <Globe />
            </div>
            <h2>{t("Web Preview", "网页预览")}</h2>
            <p>
              {t(
                "Enter a URL above or pick a quick target",
                "输入网址或选择下方快捷入口",
              )}
            </p>
            <div className="hwp-chips">
              {[3000, 5173, 8080].map((port) => (
                <button key={port} onClick={() => go("localhost:" + port)}>
                  localhost:{port}
                </button>
              ))}
            </div>
            {!!recent.length && (
              <div className="hwp-recent">
                <div className="hwp-caption">
                  {t("Recent URLs", "最近访问")}
                </div>
                {recent.map((item) => {
                  const { host, pathname } = new URL(item);
                  return (
                    <div key={item}>
                      <button title={item} onClick={() => go(item)}>
                        {host}
                        {pathname !== "/" && pathname}
                      </button>
                      <button
                        title={t("Remove from recent", "从最近访问中移除")}
                        onClick={() =>
                          setRecent((items) => items.filter((x) => x !== item))
                        }
                      >
                        <X />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {browser ? (
        <div ref={container} className="hwp-native" hidden={!url} />
      ) : (
        url && (
          <>
            {url && !stopped && (
              <iframe
                key={revision}
                title="Web Preview"
                sandbox="allow-scripts allow-forms allow-popups"
                src={url}
                onLoad={() => load(false)}
              />
            )}
            <small>
              {stopped
                ? t("Stopped. Reload to retry.", "已停止，请重新加载。")
                : t(
                    "If this site blocks framing, open it externally.",
                    "如果网站禁止嵌入，请在外部浏览器打开。",
                  )}
            </small>
          </>
        )
      )}
    </div>
  );
}
