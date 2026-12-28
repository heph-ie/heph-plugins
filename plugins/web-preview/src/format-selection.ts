import type { ElementSelection } from "./host";
export const badge = (s: ElementSelection) =>
  "<" + (s.componentName || s.tagName) + ">";
export const sourceLabel = (s: ElementSelection) =>
  s.source
    ? [s.source.file, s.source.line].filter((x) => x != null).join(":")
    : s.selector;
function block(language: string, value: string) {
  const fence = "`".repeat(
    Math.max(3, ...Array.from(value.matchAll(/`+/g), (m) => m[0].length + 1)),
  );
  return [fence + language, value, fence].join("\n");
}
export function formatSelection(s: ElementSelection, note: string) {
  const styles = Object.entries(s.styles ?? {})
    .filter(([, v]) => v && !/^(initial|unset|inherit|revert|normal)$/.test(v))
    .map(([k, v]) => k + ": " + v + ";")
    .join("\n");
  return [
    "## Picked element",
    "Page: " + (s.pageTitle ? s.pageTitle + " — " : "") + s.pageUrl,
    (s.componentName ? "React component" : "Element") + ": `" + badge(s) + "`",
    s.source && "Source: " + sourceLabel(s),
    "CSS selector: " + s.selector,
    styles && block("css", styles.slice(0, 3000)),
    s.htmlPreview && block("html", s.htmlPreview.slice(0, 4000)),
    note.trim() && "User note: " + note.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function enter(e: React.KeyboardEvent) {
  const k = e.nativeEvent;
  return (
    !k.isComposing &&
    k.keyCode !== 229 &&
    k.key !== "Process" &&
    e.key === "Enter"
  );
}
