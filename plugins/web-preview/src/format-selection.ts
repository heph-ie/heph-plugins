import type { ElementSelection, ElementSelectionItem } from "./host";
const badge = (s: ElementSelectionItem) =>
  "<" + (s.componentName || s.tagName) + ">";
const sourceLabel = (s: ElementSelectionItem) =>
  s.source
    ? [s.source.file, s.source.line].filter((x) => x != null).join(":")
    : s.selector;
function block(language: string, value: string) {
  const fence = "`".repeat(
    Math.max(3, ...Array.from(value.matchAll(/`+/g), (m) => m[0].length + 1)),
  );
  return [fence + language, value, fence].join("\n");
}
function describe(s: ElementSelectionItem) {
  const styles = Object.entries(s.styles ?? {})
    .filter(([, v]) => v && !/^(initial|unset|inherit|revert|normal)$/.test(v))
    .map(([k, v]) => k + ": " + v + ";")
    .join("\n");
  return [
    (s.componentName ? "React component" : "Element") + ": `" + badge(s) + "`",
    s.source && "Source: " + sourceLabel(s),
    "CSS selector: " + s.selector,
    styles && block("css", styles.slice(0, 3000)),
    s.htmlPreview && block("html", s.htmlPreview.slice(0, 4000)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function pageAddress(value: string) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol)) return url.origin + url.pathname;
  } catch {
    /* Never share an invalid raw address. */
  }
  return "";
}

export function formatSelection(s: ElementSelection, locale = "en") {
  const items = s.elements?.length ? s.elements : [s];
  const first = items[0];
  const multiple = items.length > 1;
  const title = multiple
    ? locale === "zh-CN"
      ? items.length + " 个元素"
      : items.length + " elements"
    : badge(first);
  const subtitle = first.source
    ? sourceLabel(first).split(/[\\/]/).pop()
    : first.selector;
  const note = s.comment?.trim() || undefined;
  const text = [
    note,
    multiple ? "## Picked elements" : "## Picked element",
    "Page: " +
      (s.pageTitle ? s.pageTitle + " — " : "") +
      pageAddress(s.pageUrl),
    ...items.map(describe),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { title, subtitle, note, text };
}
