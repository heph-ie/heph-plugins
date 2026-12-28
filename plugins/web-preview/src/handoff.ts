import {
  activeTarget,
  tr,
  type Host,
  type Target,
  type ElementSelection,
} from "./host";
import { formatSelection } from "./format-selection";

export async function handoff(
  ctx: Host,
  target: Target | undefined,
  s: ElementSelection,
  locale: string,
  current: () => boolean,
) {
  if (!current()) return;
  const { title, subtitle, note, text } = formatSelection(s, locale);
  const valid = () => {
    const now = activeTarget(ctx);
    return (
      current() &&
      target?.workspaceId === now?.workspaceId &&
      target?.threadId === now?.threadId
    );
  };
  const notify = (en: string, zh: string) =>
    valid() && ctx.toast.show({ title: tr(ctx, en, zh) });
  if (!valid()) return;
  if (s.action === "copy") {
    await navigator.clipboard.writeText(text);
    notify("Copied element context", "已复制元素上下文");
    return;
  }
  if (!target) {
    notify("Select a chat before attaching", "请先选择对话");
    return;
  }
  const files = s.screenshot
    ? [new File([s.screenshot], "picked-element.png", { type: "image/png" })]
    : [];
  const submit = s.action === "send";
  try {
    const payload = {
      target,
      kind: "element" as const,
      title,
      subtitle,
      note,
      text,
      files,
      submit,
    };
    const bus = ctx.actions.invokeActionResult ? ctx.actions : ctx;
    const outcome = bus.invokeActionResult
      ? await bus.invokeActionResult("composer.attachContext", payload)
      : {
          status: "ok" as const,
          value: await ctx.actions.invoke("composer.attachContext", payload),
        };
    if (!valid()) return;
    let sent = false;
    if (outcome.status === "unsupported") {
      const fallback = await ctx.actions.invoke("composer.insertText", {
        text,
      });
      if (fallback?.inserted !== true) throw Error();
    } else {
      if (outcome.status !== "ok") throw Error();
      const result = outcome.value;
      if (
        !result ||
        typeof result !== "object" ||
        !("attached" in result) ||
        result.attached !== true
      )
        throw Error();
      sent = submit && "submitted" in result && result.submitted === true;
    }
    if (!valid()) return;
    if (sent) notify("Sent to chat", "已发送给 Agent");
    else notify("Attached to chat", "已附加到对话");
  } catch {
    notify("Could not attach to chat", "无法附加到对话");
  }
}
