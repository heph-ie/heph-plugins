import { useEffect, useRef, useState, useCallback } from "react";
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  Crosshair,
  ExternalLink,
  Trash2,
  Import,
} from "lucide-react";
import {
  activeTarget,
  tr,
  type Host,
  type Params,
  type DesktopBrowserView,
  type ElementSelection,
  type Target,
  type BrowserState,
} from "./host";
import { SelectionCard } from "./SelectionCard";
import { enter } from "./format-selection";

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
  const [profileId, profile] = useState("default");
  const [view, setView] = useState<DesktopBrowserView>();
  const [state, update] = useState<BrowserState>();
  const [picking, pick] = useState(false);
  const [card, review] = useState<{
    selection: ElementSelection;
    target?: Target;
  }>();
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
    [browser, display, fail, ctx],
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
    return ctx.inspector.subscribe(() => sync());
  }, [ctx, params, go]);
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
        const hide = watchVisibility(container.current!, v);
        const initial = current.current;
        const unsubscribe = v.subscribe((s) => {
          update(s);
          if (
            /^https?:\/\//i.test(s.url) &&
            normalize(s.url) &&
            s.url !== current.current
          )
            display(s.url);
        });
        cleanup = () => {
          unsubscribe();
          hide();
          v.dispose();
        };
        if (initial) void v.navigate(initial).catch(fail);
      })
      .catch(fail);
    return () => {
      disposed = true;
      live.current = undefined;
      cleanup?.();
      setView(undefined);
      update(undefined);
      pick(false);
      review(undefined);
    };
  }, [browser, profileId, display, fail]);
  async function select() {
    if (!view) return;
    const target = activeTarget(ctx);
    pick(true);
    try {
      const selection = await view.pickElement();
      if (selection && live.current === view) review({ selection, target });
    } catch {
      fail();
    } finally {
      if (live.current === view) pick(false);
    }
  }
  async function migrate() {
    if (!browser) return;
    const { status } = await browser.requestProfileMigration(profileId, {
      siteHost: url ? new URL(url).hostname : undefined,
    });
    ctx.toast.show({
      title: {
        completed: tr(ctx, "Cookies imported", "已导入 Cookie"),
        cancelled: tr(ctx, "Import cancelled", "已取消导入"),
        unsupported: tr(ctx, "Import unsupported", "不支持导入"),
      }[status],
    });
  }
  function move(delta: number) {
    const index = history.index + delta;
    if (browser) void (delta < 0 ? view?.back() : view?.forward())?.catch(fail);
    else go(history.items[index], index);
  }
  return (
    <div className="hwp">
      <header>
        <button
          title="Back"
          disabled={browser ? !state?.canGoBack : history.index < 1}
          onClick={() => move(-1)}
        >
          <ArrowLeft />
        </button>
        <button
          title="Forward"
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
          title="Reload"
          disabled={!url}
          onClick={() =>
            browser ? view?.reload().catch(fail) : go(url, history.index)
          }
        >
          <RotateCw />
        </button>
        <button
          title="Stop"
          disabled={browser ? !state?.loading : !loading}
          onClick={() => {
            if (browser) view?.stop().catch(fail);
            else {
              stop(true);
              load(false);
            }
          }}
        >
          <X />
        </button>
        <input
          aria-label="URL"
          title={state?.title}
          placeholder="localhost:3000"
          value={draft}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (enter(e)) go(draft);
          }}
        />
        {browser && (
          <>
            <select
              aria-label="Profile"
              value={profileId}
              onChange={(e) => profile(e.target.value)}
            >
              <option value="default">Default</option>
              <option value="work">Work</option>
              <option value="ephemeral">Ephemeral</option>
            </select>
            <button
              title="Import cookies…"
              onClick={() => migrate().catch(fail)}
            >
              <Import />
            </button>
            <button
              title="Clear cookies"
              onClick={() => browser.clearProfile(profileId).catch(fail)}
            >
              <Trash2 />
            </button>
            <button
              title="Pick element"
              disabled={!view || picking || !!card}
              aria-pressed={picking}
              onClick={select}
            >
              <Crosshair />
              {picking && "Picking…"}
            </button>
          </>
        )}
        <button
          title="Open externally"
          disabled={!url}
          onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
        >
          <ExternalLink />
        </button>
      </header>
      {browser ? (
        <div ref={container} className="hwp-native" />
      ) : (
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
              ? "Stopped. Reload to retry."
              : url
                ? "If this site blocks framing, open it externally."
                : "Enter a URL to preview a site."}
          </small>
        </>
      )}
      {card && (
        <SelectionCard ctx={ctx} {...card} dismiss={() => review(undefined)} />
      )}
    </div>
  );
}
