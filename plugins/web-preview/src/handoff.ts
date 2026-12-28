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
) {
  const { title, subtitle, note, text } = formatSelection(s, locale);
  const notify = (en: string, zh: string) =>
    ctx.toast.show({ title: tr(ctx, en, zh) });
  if (s.action === "copy") {
    await navigator.clipboard.writeText(text);
    notify("Copied element context", "已复制元素上下文");
    return;
  }
  function matches() {
    const now = activeTarget(ctx);
    if (
      target &&
      target.workspaceId === now?.workspaceId &&
      target.threadId === now.threadId
    )
      return true;
    notify(
      "Select the original chat before attaching",
      "请先切回选择元素时的对话",
    );
    return false;
  }
  if (!matches()) return;
  const files = s.screenshot
    ? [new File([s.screenshot], "picked-element.png", { type: "image/png" })]
    : [];
  const submit = s.action === "send";
  try {
    let result;
    try {
      result = await ctx.actions.invoke("composer.attachContext", {
        target,
        kind: "element",
        title,
        subtitle,
        note,
        text,
        files,
        submit,
      });
    } catch (error) {
      if (
        !/unknown action|(?:unregistered|unavailable) action|(?:action|attachContext).*?(?:unavailable|not registered|unregistered|not found)/i.test(
          String(error),
        )
      )
        throw error;
    }
    if (result === undefined) {
      if (!matches()) return;
      const fallback = await ctx.actions.invoke("composer.insertText", {
        text,
      });
      if (fallback?.inserted !== true) throw Error();
    } else if (result?.attached !== true) throw Error();
    if (submit && result?.submitted === true)
      notify("Sent to chat", "已发送给 Agent");
    else notify("Attached to chat", "已附加到对话");
  } catch {
    notify("Could not attach to chat", "无法附加到对话");
  }
}
