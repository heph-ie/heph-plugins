import { createRoot } from "react-dom/client"
import { PdfViewer } from "./PdfViewer"
import "./pdf-preview.css"

export interface Target {
  workspaceId: string
  threadId?: string
  path: string
  file: { previewUrl?: string }
}
interface ActionCapabilities {
  invokeActionResult?(
    name: string,
    payload: unknown,
  ): Promise<
    | { status: "ok"; value: unknown }
    | { status: "unsupported" | "failed" | "rejected" }
  >
}
export interface Context extends ActionCapabilities {
  toast: { show(input: { title: string }): void }
  resourceUrl(path: string): string
  workbench: {
    getSnapshot(): {
      locale: string
      activeWorkspaceId?: string | null
      activeThreadId?: string | null
    }
  }
  actions: ActionCapabilities & {
    invoke(name: string, input: unknown): unknown
  }
}
interface Previewer {
  id: string
  patterns: string[]
  priority: "extension"
  canPreview(target: Target): boolean
  mount(container: HTMLElement, target: Target): () => void
}
export default function apply(
  ctx: Context & {
    ui: { register(slot: "filePreviewer", spec: Previewer): void }
  },
) {
  ctx.ui.register("filePreviewer", {
    id: "heph.pdf-preview",
    patterns: ["*.pdf"],
    priority: "extension",
    canPreview: (target) => Boolean(target.file.previewUrl),
    mount(container, target) {
      const root = createRoot(container)
      root.render(<PdfViewer ctx={ctx} target={target} />)
      return () => queueMicrotask(() => root.unmount())
    },
  })
}
