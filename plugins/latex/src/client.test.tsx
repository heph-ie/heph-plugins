import { it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import apply, { Setup } from "./client";
import type { Context } from "../../../tools/plugin-ui";
afterEach(cleanup);
const target = { workspaceId: "w", threadId: "t" };
function fixture(ready: boolean) {
  let invoke!: (p: unknown) => unknown;
  const ctx = {
    toast: { show: vi.fn() },
    inspector: { openTab: vi.fn(), openResource: vi.fn(() => true) },
    ui: { register: vi.fn() },
    actions: {
      register: (id: string, fn: typeof invoke) => {
        expect(id).toBe("heph.latex.buildPdf");
        invoke = fn;
      },
    },
    workbench: {
      getSnapshot: () => ({
        locale: "en",
        activeWorkspaceId: "w",
        activeThreadId: "t",
      }),
    },
    rpc: {
      call: vi.fn(async (m: string) =>
        m === "latex.detect"
          ? {
              ready,
              installedTools: {},
              missingTools: ["latexmk"],
              destination: "/fixture",
            }
          : m === "latex.buildPdf"
            ? {
                ok: true,
                diagnostics: [],
                durationMs: 120,
                logExcerpt: "Complete",
                pdfRelativePath: "paper 1.pdf",
              }
            : { phase: "idle" },
      ),
    },
  } as unknown as Context;
  apply(ctx);
  return { ctx, invoke };
}
it("opens the setup panel without installing until confirmed", async () => {
  const { ctx, invoke } = fixture(false);
  await invoke(target);
  expect(ctx.inspector.openTab).toHaveBeenCalledWith("latex");
  render(<Setup ctx={ctx} target={target} />);
  fireEvent.click(await screen.findByText("Install TinyTeX + latexmk"));
  expect(ctx.rpc.call).not.toHaveBeenCalledWith(
    "latex.installTinyTex",
    expect.anything(),
  );
  fireEvent.click(screen.getByText("Confirm installation"));
  await waitFor(() =>
    expect(ctx.rpc.call).toHaveBeenCalledWith("latex.installTinyTex", {
      confirmed: true,
    }),
  );
});
it("opens an encoded workspace PDF and toasts success", async () => {
  const { ctx, invoke } = fixture(true);
  await invoke(target);
  expect(ctx.inspector.openResource).toHaveBeenCalledWith(
    "heph://file/paper%201.pdf?workspaceId=w&threadId=t",
  );
  expect(ctx.toast.show).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "done" }),
  );
});
it("builds on Enter only after composition in the compact inspector", async () => {
  const { ctx } = fixture(true);
  render(<Setup ctx={ctx} target={target} />);
  await screen.findByText("Ready");
  expect(screen.queryByText("Toolchain")).toBeNull();
  const field = screen.getByPlaceholderText(/Auto-detect/);
  fireEvent.change(field, { target: { value: "论文.tex" } });
  for (const event of [
    { key: "Process" },
    { key: "Enter", keyCode: 229 },
    { key: "Enter", isComposing: true },
  ])
    fireEvent.keyDown(field, event);
  expect(ctx.rpc.call).not.toHaveBeenCalledWith(
    "latex.buildPdf",
    expect.anything(),
  );
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Built");
  expect(ctx.rpc.call).toHaveBeenCalledWith("latex.buildPdf", {
    ...target,
    file: "论文.tex",
    jobId: expect.any(String),
  });
});
it("suppresses inspector navigation after switching threads", async () => {
  const { ctx, invoke } = fixture(true);
  const snapshot = ctx.workbench.getSnapshot();
  ctx.workbench.getSnapshot = () => snapshot;
  const pending = invoke(target);
  await Promise.resolve();
  Object.assign(snapshot, { activeThreadId: "next" });
  await pending;
  expect(ctx.inspector.openResource).not.toHaveBeenCalled();
  expect(ctx.inspector.openTab).not.toHaveBeenCalled();
});
it("recovers after a missed installation poll and detects again", async () => {
  const { ctx } = fixture(false);
  let polls = 0;
  vi.mocked(ctx.rpc.call).mockImplementation(async (method) => {
    if (method === "latex.installStatus") {
      if (++polls === 2) throw Error();
      return { phase: polls === 1 ? "running" : "done" };
    }
    return { ready: polls === 3, installedTools: {}, missingTools: [] };
  });
  render(<Setup ctx={ctx} target={target} />);
  await screen.findByText(/Retrying/, {}, { timeout: 2500 });
  await screen.findByText("Ready", {}, { timeout: 3000 });
  expect(polls).toBe(3);
});
