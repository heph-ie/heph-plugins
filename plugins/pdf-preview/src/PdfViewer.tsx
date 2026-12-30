import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import {
  getDocument,
  GlobalWorkerOptions,
  PasswordResponses,
  type PDFDocumentProxy,
} from "pdfjs-dist"
import {
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Minus,
  MoveHorizontal,
  Plus,
  Search,
  X,
} from "lucide-react"
import type { Context, Target } from "./client"
import { Page, type Size, type Hit } from "./Page"

// Keep these relative to the installed client module, including in production.
export function pdfAssets(ctx: Context, base = import.meta.url) {
  function asset(rel: string) {
    const resolved = new URL(rel, base)
    return resolved.pathname.startsWith("/api/")
      ? ctx.resourceUrl(resolved.pathname)
      : resolved.href
  }
  const workerSrc = asset("./pdf.worker.min.mjs")
  const cMapUrl = asset("./cmaps/")
  const standardFontDataUrl = asset("./standard_fonts/")
  const wasmUrl = asset("./wasm/")
  if (
    [cMapUrl, standardFontDataUrl, wasmUrl].every((url) => !/[?#]/.test(url))
  ) {
    return { workerSrc, options: { cMapUrl, standardFontDataUrl, wasmUrl } }
  }
  // PDF.js appends filenames to directory strings and requires a trailing slash.
  // Use its main-thread factories when credentials follow the directory path.
  async function read(directory: string, filename: string) {
    const url = new URL(directory, window.location.href)
    url.pathname += encodeURIComponent(filename)
    const response = await fetch(url.href)
    if (!response.ok) throw Error("PDF asset unavailable")
    return new Uint8Array(await response.arrayBuffer())
  }
  function binaryFactory(directory: string) {
    return class {
      fetch({ filename }: { filename: string }) {
        return read(directory, filename)
      }
    }
  }
  return {
    workerSrc,
    options: {
      useWorkerFetch: false,
      CMapReaderFactory: class {
        async fetch({ name }: { name: string }) {
          return {
            cMapData: await read(cMapUrl, name + ".bcmap"),
            isCompressed: true,
          }
        }
      },
      StandardFontDataFactory: binaryFactory(standardFontDataUrl),
      WasmFactory: binaryFactory(wasmUrl),
    },
  }
}
function composing(e: KeyboardEvent) {
  return e.nativeEvent.isComposing || e.keyCode === 229 || e.key === "Process"
}
const defaultSize = { width: 612, height: 792 }
const SELECTION_LIMIT = 8192

type Props = { ctx: Context; target: Target }
type Password = { submit: (value: string) => void; wrong: boolean }
export function PdfViewer({ ctx, target }: Props) {
  const zh = ctx.workbench.getSnapshot().locale === "zh-CN"
  const url = ctx.resourceUrl(target.file.previewUrl!)
  const passwordField = useRef<HTMLInputElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [password, prompt] = useState<Password>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    let closed = false
    setPdf(undefined)
    fail(false)
    prompt(undefined)
    const { workerSrc, options } = pdfAssets(ctx)
    GlobalWorkerOptions.workerSrc = workerSrc
    const task = getDocument({ url, cMapPacked: true, ...options })
    task.onPassword = (submit: (value: string) => void, reason: number) => {
      if (!closed)
        prompt({
          submit,
          wrong: reason === PasswordResponses.INCORRECT_PASSWORD,
        })
    }
    task.promise.then(
      (doc) => {
        if (!closed) setPdf(doc)
      },
      () => {
        if (!closed) fail(true)
      },
    )
    return () => {
      closed = true
      void task.destroy()
    }
  }, [ctx, url])
  const error = zh ? "无法打开 PDF" : "Could not open PDF"
  function unlock(input: HTMLInputElement) {
    prompt(undefined)
    password?.submit(input.value)
  }
  return (
    <section className="heph-pdf" tabIndex={-1}>
      {failed ? (
        <div role="alert">{error}</div>
      ) : password ? (
        <div className="pdf-tools">
          <label>
            {password.wrong
              ? zh
                ? "密码错误"
                : "Incorrect password"
              : zh
                ? "请输入密码"
                : "PDF password"}
            <input
              ref={passwordField}
              autoFocus
              type="password"
              onKeyDown={(e) => {
                e.stopPropagation()
                if (!composing(e) && e.key === "Enter") unlock(e.currentTarget)
              }}
            />
          </label>
          <button onClick={() => unlock(passwordField.current!)}>
            {zh ? "打开" : "Open"}
          </button>
        </div>
      ) : pdf ? (
        <Reader ctx={ctx} target={target} pdf={pdf} zh={zh} />
      ) : (
        <div role="status">{zh ? "正在加载…" : "Loading…"}</div>
      )}
    </section>
  )
}

function Reader({
  ctx,
  target,
  pdf,
  zh,
}: Props & { pdf: PDFDocumentProxy; zh: boolean }) {
  const t = (en: string, cn: string) => (zh ? cn : en)
  const count = pdf.numPages
  const pane = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ width: 650, height: 800, top: 0 })
  const [sizes, setSizes] = useState<Record<number, Size>>({})
  const measure = useCallback(
    (n: number, s: Size) =>
      setSizes((prev) => (prev[n] ? prev : { ...prev, [n]: s })),
    [],
  )
  const [zoom, setZoom] = useState<number>()
  const base = sizes[1] ?? defaultSize
  const scale = zoom ?? Math.max(0.1, (view.width - 32) / base.width)
  const layout = useMemo(() => {
    let top = 12
    const pages = Array.from({ length: count }, (_, i) => {
      const size = sizes[i + 1] ?? base
      const box = {
        top,
        width: size.width * scale,
        height: size.height * scale,
        num: i + 1,
      }
      top += box.height + 12
      return box
    })
    return { pages, height: top }
  }, [sizes, count, scale])
  const pages = layout.pages
  const firstVisible = pages.findIndex((p) => p.top + p.height > view.top)
  const first = firstVisible < 0 ? count - 1 : firstVisible
  const last = pages.findIndex((p) => p.top > view.top + view.height)
  const current =
    pages.find(
      (p) =>
        p.top + p.height >
        view.top + Math.min(view.height / 2, pages[first].height / 2),
    )?.num ?? count
  const [draft, setDraft] = useState<string>()
  const update = useCallback(() => {
    const el = pane.current!
    setView({
      width: el.clientWidth || 650,
      height: el.clientHeight || 800,
      top: el.scrollTop,
    })
  }, [])
  useLayoutEffect(() => {
    update()
    const observer = new ResizeObserver(update)
    observer.observe(pane.current!)
    return () => observer.disconnect()
  }, [update])
  // Preserve the reading position when the zoom or estimated page heights change.
  const anchor = useRef({ num: 1, fraction: 0 })
  useLayoutEffect(() => {
    const { num, fraction } = anchor.current
    const box = pages[num - 1]
    pane.current!.scrollTop = box.top - 12 + box.height * fraction
    update()
  }, [pages, update])
  useLayoutEffect(() => {
    const p = pages[first]
    anchor.current = {
      num: p.num,
      fraction: (pane.current!.scrollTop - p.top + 12) / p.height,
    }
  }, [first, pages, view.top])
  function jump(n: number) {
    const num = Math.min(count, Math.max(1, Math.round(n) || 1))
    pane.current!.scrollTop = pages[num - 1].top - 12
    setDraft(undefined)
    update()
  }
  type SearchState = {
    pdf: PDFDocumentProxy
    revision: number
    query: string
  } & (
    | { kind: "closed" | "idle" | "searching" }
    | { kind: "results"; hits: Hit[]; index: number }
    | { kind: "failed"; error: string }
  )
  const input = useRef<HTMLInputElement>(null)
  const [attachmentError, setAttachmentError] = useState("")
  const generation = useRef(0)
  const [state, setSearch] = useState<SearchState>({
    pdf,
    revision: 0,
    query: "",
    kind: "closed",
  })
  const open = state.pdf === pdf && state.kind !== "closed"
  const hits = open && state.kind === "results" ? state.hits : []
  const index = state.kind === "results" ? state.index : 0
  const busy = state.kind === "searching"
  const error = open && state.kind === "failed" ? state.error : ""
  useLayoutEffect(() => {
    reset(false)
    return () => {
      generation.current++
    }
  }, [pdf])
  function reset(visible: boolean, query = "") {
    setSearch({
      pdf,
      revision: ++generation.current,
      query,
      kind: visible ? "idle" : "closed",
    })
  }
  function move(delta: number) {
    if (!hits.length) return
    const next = (index + delta + hits.length) % hits.length
    if (state.kind === "results") setSearch({ ...state, index: next })
    jump(hits[next].page)
  }
  async function find() {
    if (hits.length) {
      move(1)
      return
    }
    const query = input.current!.value.trim().toLowerCase()
    if (!query || busy) return
    const id = ++generation.current
    const owner = { pdf, revision: id, query }
    setSearch({ ...owner, kind: "searching" })
    const results: Hit[] = []
    try {
      for (let page = 1; page <= count; page++) {
        const proxy = await pdf.getPage(page)
        if (id !== generation.current) return
        const content = await proxy
          .getTextContent()
          .finally(() => proxy.cleanup())
        if (id !== generation.current) return
        const text = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join("")
          .toLowerCase()
        for (
          let start = text.indexOf(query);
          start >= 0;
          start = text.indexOf(query, start + query.length)
        ) {
          results.push({ page, start, end: start + query.length })
        }
      }
      if (id !== generation.current) return
      setSearch({ ...owner, kind: "results", hits: results, index: 0 })
      if (results.length) jump(results[0].page)
    } catch {
      if (id === generation.current)
        setSearch({
          ...owner,
          kind: "failed",
          error: t("Search failed", "搜索失败"),
        })
    }
  }
  useEffect(() => {
    function shortcut(e: globalThis.KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "f"
      )
        return
      const root = pane.current?.closest(".heph-pdf")
      if (
        !root ||
        !(
          root.contains(document.activeElement) ||
          root.contains(window.getSelection()?.anchorNode ?? null) ||
          (document.activeElement === document.body && root.matches(":hover"))
        )
      )
        return
      e.preventDefault()
      e.stopPropagation()
      if (!input.current) reset(true)
      input.current?.select()
    }
    window.addEventListener("keydown", shortcut, true)
    return () => window.removeEventListener("keydown", shortcut, true)
  }, [])
  async function send() {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined
    const inside =
      range && pane.current!.contains(range.commonAncestorContainer)
    const quote = inside
      ? selection!
          .toString()
          .trim()
          .slice(0, SELECTION_LIMIT)
          .replace(/[\uD800-\uDBFF]$/, "")
      : ""
    const page =
      (quote &&
        range?.startContainer.parentElement?.closest<HTMLElement>("[data-page]")
          ?.dataset.page) ||
      current
    const title = "@" + target.path + " (p." + page + ")"
    const text = quote ? title + "\n" + quote : title
    setAttachmentError("")
    function report(title: string) {
      setAttachmentError(title)
      ctx.toast.show({ title })
    }
    const origin = {
      workspaceId: target.workspaceId,
      threadId: target.threadId,
    }
    const payload = { target: origin, kind: "pdf", title, text }
    const bus = ctx.actions.invokeActionResult ? ctx.actions : ctx
    try {
      const outcome = bus.invokeActionResult
        ? await bus.invokeActionResult("composer.attachContext", payload)
        : {
            status: "ok" as const,
            value: await ctx.actions.invoke("composer.attachContext", payload),
          }
      if (outcome.status !== "unsupported") {
        const value = outcome.status === "ok" && outcome.value
        if (
          !value ||
          typeof value !== "object" ||
          !("attached" in value) ||
          value.attached !== true
        )
          report(t("Could not attach to this chat", "无法附加到当前聊天"))
        return
      }
      const snapshot = ctx.workbench.getSnapshot()
      if (
        snapshot.activeWorkspaceId !== origin.workspaceId ||
        (snapshot.activeThreadId ?? undefined) !== origin.threadId
      ) {
        report(t("Select the original chat before attaching", "请先切回原对话"))
        return
      }
      const result = await ctx.actions.invoke("composer.insertText", { text })
      if (
        !result ||
        typeof result !== "object" ||
        !("inserted" in result) ||
        result.inserted !== true
      )
        report(t("No active chat composer", "当前没有可用的聊天输入框"))
    } catch {
      report(t("Could not send to chat", "无法发送到聊天"))
    }
  }
  const prev = t("Previous page", "上一页"),
    next = t("Next page", "下一页"),
    search = t("Find in PDF", "在 PDF 中查找")
  return (
    <>
      <div className="pdf-tools" role="toolbar">
        <button
          aria-label={prev}
          disabled={current === 1}
          onClick={() => jump(current - 1)}
        >
          <ChevronLeft />
        </button>
        <input
          aria-label={t("Page", "页码")}
          inputMode="numeric"
          value={draft ?? current}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !composing(e))
              jump(Number(draft) || current)
          }}
        />
        <span>/ {count}</span>
        <button
          aria-label={next}
          disabled={current === count}
          onClick={() => jump(current + 1)}
        >
          <ChevronRight />
        </button>
        <button
          aria-label={t("Zoom out", "缩小")}
          onClick={() => setZoom(Math.max(0.1, scale / 1.2))}
        >
          <Minus />
        </button>
        <span>{Math.round(scale * 100)}%</span>
        <button
          aria-label={t("Zoom in", "放大")}
          onClick={() => setZoom(Math.min(10, scale * 1.2))}
        >
          <Plus />
        </button>
        <button
          aria-label={t("Fit width", "适应宽度")}
          title={t("Fit width", "适应宽度")}
          aria-pressed={zoom === undefined}
          onClick={() => setZoom(undefined)}
        >
          <MoveHorizontal />
        </button>
        <button
          aria-label={search}
          title={search}
          aria-pressed={open}
          onClick={() => {
            reset(!open)
          }}
        >
          <Search />
        </button>
        <button
          aria-label={t("Send to chat", "发送到聊天")}
          title={t("Send to chat", "发送到聊天")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={send}
        >
          <MessageSquarePlus />
        </button>
      </div>
      {open && (
        <div className="pdf-tools">
          <input
            type="search"
            aria-label={search}
            placeholder={search}
            autoFocus
            ref={input}
            onChange={(e) => reset(true, e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (composing(e)) return
              if (e.key === "Enter")
                void (e.shiftKey && hits.length ? move(-1) : find())
              if (e.key === "Escape") {
                reset(false)
                pane.current?.focus()
              }
            }}
          />
          <span aria-live="polite">
            {busy ? "…" : (hits.length ? index + 1 : 0) + " / " + hits.length}
          </span>
          <button
            disabled={!hits.length}
            aria-label={t("Previous match", "上一个匹配")}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            disabled={!hits.length}
            aria-label={t("Next match", "下一个匹配")}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </button>
          <button
            aria-label={t("Close", "关闭")}
            onClick={() => {
              reset(false)
            }}
          >
            <X />
          </button>
        </div>
      )}
      {error && <div role="alert">{error}</div>}
      {attachmentError && <div role="alert">{attachmentError}</div>}
      <div className="pdf-scroll" ref={pane} tabIndex={0} onScroll={update}>
        <div style={{ height: layout.height, position: "relative" }}>
          {pages
            .slice(Math.max(0, first - 1), last < 0 ? count : last + 1)
            .map(({ num, width, height, top }) => (
              <div key={num} data-page={num} style={{ width, height, top }}>
                <Page
                  pdf={pdf}
                  num={num}
                  scale={scale}
                  onSize={measure}
                  hit={hits[index]?.page === num ? hits[index] : undefined}
                  error={t("Could not render page", "页面渲染失败")}
                />
              </div>
            ))}
        </div>
      </div>
    </>
  )
}
