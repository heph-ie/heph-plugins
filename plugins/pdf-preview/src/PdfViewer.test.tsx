import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import apply from "./client"
import { PdfViewer, pdfAssets } from "./PdfViewer"

const mock = vi.hoisted(() => ({
  load: vi.fn(),
  cleanup: vi.fn(),
  cancel: vi.fn(),
  destroy: vi.fn(),
  read: vi.fn(),
  draw: vi.fn(),
}))
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  PasswordResponses: { INCORRECT_PASSWORD: 2 },
  getDocument: mock.load,
  TextLayer: class {
    textDivs: HTMLElement[] = []
    textContentItemsStr: string[] = []
    constructor(
      private options: { container: HTMLElement; textContentSource: string },
    ) {}
    async render() {
      const span = document.createElement("span")
      span.textContent = this.options.textContentSource
      this.textDivs.push(span)
      this.textContentItemsStr.push(span.textContent)
      this.options.container.append(span)
    }
    cancel() {}
  },
}))
const target = {
  workspaceId: "w",
  threadId: "t",
  path: "copy.pdf",
  file: { previewUrl: "/file" },
}
const ctx = {
  toast: { show: vi.fn() },
  actions: { invoke: vi.fn() },
  resourceUrl: (s: string) => "https://local.test" + s,
  workbench: { getSnapshot: () => ({ locale: "en" }) },
  ui: { register: vi.fn() },
}
const pdf = {
  numPages: 10,
  async getPage(num: number) {
    const str = [1, 6].includes(num) ? "你好 " + num : "Page " + num
    return {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 618 * scale,
        height: 800 * scale,
        userUnit: 1,
        scale,
      }),
      render: () => ({ promise: Promise.resolve(), cancel: mock.cancel }),
      cleanup: mock.cleanup,
      streamTextContent: () => str,
      getTextContent: () => mock.read(str),
    }
  },
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage: mock.draw }),
  })
  mock.load.mockReturnValue({
    promise: Promise.resolve(pdf),
    destroy: mock.destroy,
  })
  mock.read.mockImplementation((str) => Promise.resolve({ items: [{ str }] }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
async function show() {
  const view = render(<PdfViewer ctx={ctx} target={target} />)
  await screen.findByText("你好 1")
  return view
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))
it("registers only previewable PDF targets at extension priority", () => {
  apply(ctx)
  const [slot, spec] = ctx.ui.register.mock.calls[0]
  expect(slot).toBe("filePreviewer")
  expect(spec).toMatchObject({
    id: "heph.pdf-preview",
    priority: "extension",
    patterns: ["*.pdf"],
  })
  expect(spec.canPreview(target)).toBe(true)
  expect(spec.canPreview({ file: {} })).toBe(false)
})
it("loads the resource, paints a bounded window, jumps, zooms and releases pages", async () => {
  const view = await show()
  expect(mock.load).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://local.test/file",
      cMapPacked: true,
    }),
  )
  expect(mock.draw).toHaveBeenCalled()
  expect(document.querySelectorAll("canvas")).toHaveLength(2)
  const page = screen.getByLabelText("Page")
  fireEvent.change(page, { target: { value: "7" } })
  fireEvent.keyDown(page, { key: "Enter" })
  await screen.findByText("Page 7")
  expect(document.querySelectorAll("canvas")).toHaveLength(3)
  expect(screen.queryByText("你好 1")).toBeNull()
  click("Previous page")
  expect(page).toHaveProperty("value", "6")
  click("Next page")
  expect(page).toHaveProperty("value", "7")
  click("Zoom in")
  screen.getByText("120%")
  click("Fit width")
  screen.getByText("100%")
  expect(mock.cancel).toHaveBeenCalled()
  expect(mock.cleanup).toHaveBeenCalled()
  view.unmount()
  expect(mock.destroy).toHaveBeenCalled()
})
it("guards IME input and cycles through matching pages", async () => {
  await show()
  const pane = document.querySelector<HTMLElement>(".pdf-scroll")!
  pane.focus()
  fireEvent.keyDown(pane, { key: "f", metaKey: true })
  const input = screen.getByRole("searchbox")
  fireEvent.change(input, { target: { value: "你好" } })
  for (const event of [
    { key: "Enter", isComposing: true },
    { key: "Enter", keyCode: 229 },
    { key: "Process" },
  ])
    fireEvent.keyDown(input, event)
  expect(mock.read).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: "Enter" })
  await screen.findByText("1 / 2")
  click("Next match")
  screen.getByText("2 / 2")
  expect(screen.getByLabelText("Page")).toHaveProperty("value", "6")
  await waitFor(() =>
    expect(document.querySelector(".pdf-hit")?.textContent).toBe("你好"),
  )
  click("Previous match")
  expect(screen.getByLabelText("Page")).toHaveProperty("value", "1")
})
it.each(["attached", "undefined", "throws"])(
  "sends selected text with page attribution (%s)",
  async (mode) => {
    await show()
    const selection = window.getSelection()!
    selection.selectAllChildren(screen.getByText("你好 1"))
    const invoke = ctx.actions.invoke
    if (mode === "throws") invoke.mockRejectedValueOnce(new Error())
    else
      invoke.mockResolvedValueOnce(
        mode === "attached" ? { attached: true } : undefined,
      )
    invoke.mockResolvedValue({ inserted: true })
    click("Send to chat")
    const title = "@copy.pdf (p.1)",
      text = title + "\n你好 1"
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
    expect(invoke).toHaveBeenCalledWith("composer.attachContext", {
      target: { workspaceId: "w", threadId: "t" },
      title,
      kind: "pdf",
      text,
    })
    selection.removeAllRanges()
    click("Send to chat")
    expect(invoke).toHaveBeenLastCalledWith("composer.attachContext", {
      target: { workspaceId: "w", threadId: "t" },
      title,
      kind: "pdf",
      text: title,
    })
  },
)
it("prompts in Chinese and ignores password composition", () => {
  const task = {
    promise: new Promise(() => {}),
    destroy: mock.destroy,
    onPassword: vi.fn(),
  }
  mock.load.mockReturnValue(task)
  render(
    <PdfViewer
      ctx={{ ...ctx, workbench: { getSnapshot: () => ({ locale: "zh-CN" }) } }}
      target={target}
    />,
  )
  const submit = vi.fn()
  act(() => task.onPassword(submit, 2))
  const field = screen.getByLabelText("密码错误")
  fireEvent.change(field, { target: { value: "秘密" } })
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 })
  expect(submit).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: "Enter" })
  expect(submit).toHaveBeenCalledWith("秘密")
})

it.each([{ attached: false }, true, {}])(
  "reports unconfirmed attachment %j without inserting into a different thread",
  async (result) => {
    await show()
    window.getSelection()!.selectAllChildren(screen.getByText("你好 1"))
    ctx.actions.invoke.mockResolvedValueOnce(result)
    click("Send to chat")
    await screen.findByText("Could not attach to this chat")
    expect(ctx.toast.show).toHaveBeenCalledWith({
      title: "Could not attach to this chat",
    })
    expect(ctx.actions.invoke).toHaveBeenCalledTimes(1)
  },
)
it("shows a readable document failure", async () => {
  mock.load.mockReturnValue({
    promise: Promise.reject(new Error("bad file")),
    destroy: mock.destroy,
  })
  render(<PdfViewer ctx={ctx} target={target} />)
  await screen.findByText("Could not open PDF")
})
it.each(["https://daemon.test", window.location.origin])(
  "authenticates PDF assets on %s",
  async (origin) => {
    const resourceUrl = vi.fn((path: string) => origin + path + "?token=a%2Bb")
    const root = "/api/client-plugins/pdf/dist/"
    const { workerSrc, options } = pdfAssets(
      { ...ctx, resourceUrl },
      origin + root + "client.js?token=old",
    )
    expect(resourceUrl.mock.calls.flat()).toEqual(
      ["pdf.worker.min.mjs", "cmaps/", "standard_fonts/", "wasm/"].map(
        (name) => root + name,
      ),
    )
    expect(workerSrc).toBe(origin + root + "pdf.worker.min.mjs?token=a%2Bb")
    if (!options.CMapReaderFactory)
      throw Error("Missing authenticated factories")
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(new Uint8Array([1])))
    try {
      await new options.CMapReaderFactory().fetch({ name: "Adobe" })
      await new options.StandardFontDataFactory().fetch({
        filename: "font.ttf",
      })
      await new options.WasmFactory().fetch({ filename: "codec.wasm" })
      expect(request.mock.calls.flat()).toEqual(
        ["cmaps/Adobe.bcmap", "standard_fonts/font.ttf", "wasm/codec.wasm"].map(
          (path) => origin + root + path + "?token=a%2Bb",
        ),
      )
    } finally {
      request.mockRestore()
    }
  },
)
it.each([undefined, false, { inserted: false }, true])(
  "reports unconfirmed page attachment %j",
  async (result) => {
    await show()
    window.getSelection()!.removeAllRanges()
    ctx.actions.invoke.mockResolvedValueOnce(result)
    click("Send to chat")
    await waitFor(() =>
      expect(ctx.toast.show).toHaveBeenCalledWith({
        title: "Could not attach to this chat",
      }),
    )
  },
)

it("bounds PDF selections and targets page references", async () => {
  await show()
  const span = screen.getByText("你好 1")
  span.textContent = "a".repeat(10000)
  window.getSelection()!.selectAllChildren(span)
  ctx.actions.invoke.mockResolvedValue({ attached: true })
  click("Send to chat")
  expect(ctx.actions.invoke.mock.calls[0][1].text.length).toBeLessThan(8300)
  window.getSelection()!.removeAllRanges()
  click("Send to chat")
  expect(ctx.actions.invoke).toHaveBeenLastCalledWith(
    "composer.attachContext",
    expect.objectContaining({
      kind: "pdf",
      target: { workspaceId: "w", threadId: "t" },
    }),
  )
})

it.each(["t", "other"])(
  "checks current thread %s before unsupported fallback",
  async (thread) => {
    const actions = {
      invokeActionResult: vi.fn().mockResolvedValue({ status: "unsupported" }),
      invoke: vi.fn().mockResolvedValue({ inserted: true }),
    }
    render(
      <PdfViewer
        ctx={{
          ...ctx,
          actions,
          workbench: {
            getSnapshot: () => ({
              locale: "en",
              activeWorkspaceId: "w",
              activeThreadId: thread,
            }),
          },
        }}
        target={target}
      />,
    )
    await screen.findByText("你好 1")
    click("Send to chat")
    await waitFor(() => expect(actions.invokeActionResult).toHaveBeenCalled())
    expect(actions.invoke).toHaveBeenCalledTimes(thread === "t" ? 1 : 0)
    if (thread === "t")
      expect(actions.invoke).toHaveBeenCalledWith("composer.insertText", {
        text: "@copy.pdf (p.1)",
      })
  },
)

it("keeps search errors visible after attachment failure", async () => {
  await show()
  mock.read.mockRejectedValueOnce(Error())
  click("Find in PDF")
  const input = screen.getByRole("searchbox")
  fireEvent.change(input, { target: { value: "query" } })
  fireEvent.keyDown(input, { key: "Enter" })
  await screen.findByText("Search failed")
  ctx.actions.invoke.mockResolvedValueOnce({ attached: false })
  click("Send to chat")
  await screen.findByText("Could not attach to this chat")
  screen.getByText("Search failed")
})
it.each(["edit", "close", "escape"])(
  "clears a failed search on %s",
  async (mode) => {
    await show()
    mock.read.mockRejectedValueOnce(Error())
    click("Find in PDF")
    const input = screen.getByRole("searchbox")
    fireEvent.change(input, { target: { value: "query" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await screen.findByText("Search failed")
    if (mode === "close") click("Close")
    else if (mode === "escape") fireEvent.keyDown(input, { key: "Escape" })
    else fireEvent.change(input, { target: { value: "other" } })
    expect(screen.queryByText("Search failed")).toBeNull()
  },
)
