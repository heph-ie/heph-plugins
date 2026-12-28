import { useState, useEffect } from "react";
import {
  activeTarget,
  tr,
  type Host,
  type ElementSelection,
  type Target,
} from "./host";
import { formatSelection, enter, badge, sourceLabel } from "./format-selection";
export function SelectionCard({
  ctx,
  selection: s,
  target,
  dismiss,
}: {
  ctx: Host;
  selection: ElementSelection;
  target?: Target;
  dismiss: () => void;
}) {
  const [note, set] = useState("");
  const [image, show] = useState<string>();
  const [busy, lock] = useState(false);
  useEffect(() => {
    if (!s.screenshot) return;
    const url = URL.createObjectURL(s.screenshot);
    show(url);
    return () => URL.revokeObjectURL(url);
  }, [s]);
  function matchesTarget() {
    const now = activeTarget(ctx);
    if (
      target?.threadId &&
      now?.workspaceId === target.workspaceId &&
      now.threadId === target.threadId
    )
      return true;
    ctx.toast.show({
      title: tr(
        ctx,
        "Select the original chat before attaching",
        "请先切回选择元素时的对话",
      ),
    });
    return false;
  }
  async function attach() {
    if (busy || !matchesTarget()) return;
    lock(true);
    const text = formatSelection(s, note);
    const files = s.screenshot
      ? [new File([s.screenshot], "picked-element.png", { type: "image/png" })]
      : [];
    try {
      let result;
      try {
        result = await ctx.actions.invoke("composer.attachContext", {
          target,
          title: badge(s),
          text,
          files,
        });
      } catch (e) {
        if (
          !/unknown action|(?:action|attachContext).*?(?:unavailable|not registered|not found|unsupported)|^(?:Error: )?(?:unavailable|unsupported)$/i.test(
            String(e),
          )
        )
          throw e;
      }
      if (result === undefined) {
        if (!matchesTarget()) return;
        const fallback = await ctx.actions.invoke("composer.insertText", {
          text,
        });
        if (
          !fallback ||
          typeof fallback !== "object" ||
          !("inserted" in fallback) ||
          fallback.inserted !== true
        )
          throw Error();
      } else if (
        !result ||
        typeof result !== "object" ||
        !("attached" in result) ||
        result.attached !== true
      ) {
        throw Error();
      }
      dismiss();
    } catch {
      ctx.toast.show({
        title: tr(ctx, "Could not attach to chat", "无法附加到对话"),
      });
    } finally {
      lock(false);
    }
  }
  return (
    <section>
      {image && <img src={image} alt="Picked element" />}
      <div>
        <strong>{badge(s)}</strong>{" "}
        <span title={sourceLabel(s)}>{sourceLabel(s)}</span>
        <input
          placeholder={tr(
            ctx,
            "Describe the change you want…",
            "补充修改要求…",
          )}
          value={note}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (enter(e)) void attach();
          }}
        />
      </div>
      <button disabled={busy} onClick={attach}>
        Attach to chat
      </button>
      <button disabled={busy} onClick={dismiss}>
        Dismiss
      </button>
    </section>
  );
}
