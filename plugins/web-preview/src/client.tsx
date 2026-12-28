import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Globe, RotateCw } from "lucide-react";
import { tr, type Host, type Preview } from "./host";
import { WebPreviewPanel } from "./WebPreviewPanel";
import "./client.css";

export function HtmlPreview({ ctx, target }: { ctx: Host; target: Preview }) {
  return (
    <HtmlDocument
      key={JSON.stringify([
        target.workspaceId,
        target.threadId,
        target.path,
        target.file.previewUrl,
      ])}
      ctx={ctx}
      target={target}
    />
  );
}
function HtmlDocument({ ctx, target }: { ctx: Host; target: Preview }) {
  const { file, path } = target;
  const [scripts, toggle] = useState(false);
  const [revision, reload] = useState(0);
  const inline = !file.truncated ? file.content : undefined;
  const [html, set] = useState(inline);
  const [error, fail] = useState(false);
  useEffect(() => {
    set(inline);
    fail(false);
    if (inline !== undefined) return;
    const controller = new AbortController();
    async function load() {
      if (!file.previewUrl) throw Error();
      const r = await fetch(ctx.resourceUrl(file.previewUrl), {
        signal: controller.signal,
      });
      if (!r.ok) throw Error();
      const content = await r.text();
      if (!controller.signal.aborted) set(content);
    }
    load().catch(() => {
      if (!controller.signal.aborted) fail(true);
    });
    return () => controller.abort();
  }, [inline, file.previewUrl, revision, ctx]);
  return (
    <div className="hwp">
      <header>
        <strong>{path.split(/[\\/]/).pop()}</strong>
        <button
          className="hwp-toggle"
          aria-pressed={scripts}
          onClick={() => toggle(!scripts)}
        >
          {tr(ctx, "Scripts", "允许脚本")}
        </button>
        <button
          title={tr(ctx, "Reload", "重新加载")}
          onClick={() => reload(revision + 1)}
        >
          <RotateCw size={15} />
        </button>
        {/^https?:\/\//i.test(path) && (
          <button
            title={tr(ctx, "Open in Web Preview", "在网页预览中打开")}
            onClick={() => ctx.inspector.openTab("browser", { url: path })}
          >
            <Globe />
          </button>
        )}
      </header>
      {error ? (
        <p>Could not load HTML</p>
      ) : html !== undefined ? (
        <iframe
          title={path}
          key={revision + ":" + scripts}
          sandbox={scripts ? "allow-scripts" : ""}
          srcDoc={html}
        />
      ) : (
        <p>Loading…</p>
      )}
    </div>
  );
}
function render(el: HTMLElement, node: ReactNode) {
  const root = createRoot(el);
  root.render(node);
  return () => queueMicrotask(() => root.unmount());
}
export default function apply(ctx: Host) {
  ctx.ui.register("filePreviewer", {
    id: "heph.web-preview.html",
    patterns: ["*.html", "*.htm"],
    priority: "extension",
    mount: (el, target) =>
      render(el, <HtmlPreview ctx={ctx} target={target} />),
  });
  ctx.ui.register("inspectorTab", {
    id: "heph.web-preview.browser",
    kind: "browser",
    title: "Web Preview",
    getLabel: () => tr(ctx, "Web Preview", "网页预览"),
    patterns: ["heph://url/**"],
    keepAlive: true,
    order: 60,
    iconMount: (el) => render(el, <Globe size={15} />),
    mount: (el, params) =>
      render(el, <WebPreviewPanel ctx={ctx} params={params} />),
  });
  ctx.ui.register("command", {
    id: "heph.web-preview.open",
    label: "Open Web Preview…",
    getLabel: () => tr(ctx, "Open Web Preview…", "打开网页预览…"),
    run: () => ctx.inspector.openTab("browser"),
  });
}
