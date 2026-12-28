import { useEffect, useRef, useState } from "react"
import {
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist"

export type Hit = { page: number; start: number; end: number }
export type Size = { width: number; height: number }

export function Page({
  pdf,
  num,
  scale,
  onSize,
  error,
  hit,
}: {
  pdf: PDFDocumentProxy
  num: number
  scale: number
  onSize: (num: number, size: Size) => void
  error: string
  hit?: Hit
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const [layer, setLayer] = useState<TextLayer>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    let stale = false,
      page: PDFPageProxy | undefined,
      task: RenderTask | undefined,
      text: TextLayer | undefined
    async function paint() {
      const loaded = await pdf.getPage(num)
      if (stale) return
      page = loaded
      const { width, height } = page.getViewport({ scale: 1 })
      onSize(num, { width, height })
      const viewport = page.getViewport({ scale })
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt(8000000 / (viewport.width * viewport.height)),
      )
      const buffer = document.createElement("canvas")
      buffer.width = Math.floor(viewport.width * ratio)
      buffer.height = Math.floor(viewport.height * ratio)
      task = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
      })
      await task.promise
      if (stale) return
      const visible = canvas.current!
      visible.width = buffer.width
      visible.height = buffer.height
      visible.getContext("2d")!.drawImage(buffer, 0, 0)
      buffer.width = 0
      const container = document.createElement("div")
      container.className = "pdf-text"
      container.style.setProperty(
        "--total-scale-factor",
        String(viewport.scale * viewport.userUnit),
      )
      text = new TextLayer({
        container,
        viewport,
        textContentSource: page.streamTextContent(),
      })
      await text.render()
      if (stale) return
      overlay.current!.replaceChildren(container)
      setLayer(text)
    }
    fail(false)
    paint().catch(() => {
      if (!stale) fail(true)
    })
    return () => {
      stale = true
      task?.cancel()
      text?.cancel()
      page?.cleanup()
    }
  }, [pdf, num, scale, onSize])
  useEffect(() => {
    if (!layer || !hit) return
    let offset = 0
    const highlighted: HTMLElement[] = []
    layer.textContentItemsStr.forEach((str, i) => {
      const next = offset + str.length
      if (next > hit.start && offset < hit.end) {
        const span = layer.textDivs[i]
        const mark = document.createElement("mark")
        mark.className = "pdf-hit"
        const from = Math.max(0, hit.start - offset),
          to = Math.min(str.length, hit.end - offset)
        mark.textContent = str.slice(from, to)
        span.replaceChildren(str.slice(0, from), mark, str.slice(to))
        highlighted.push(mark)
      }
      offset = next
    })
    highlighted[0]?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    return () =>
      highlighted.forEach((mark) => {
        const parent = mark.parentElement
        if (parent) parent.textContent = parent.textContent
      })
  }, [layer, hit])
  return (
    <>
      <canvas ref={canvas} />
      <div ref={overlay} />
      {failed && <div role="alert">{error}</div>}
    </>
  )
}
