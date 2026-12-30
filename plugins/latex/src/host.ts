import { abortable } from "../../../tools/abortable";
import type { HephHostContext } from "@heph/plugin-sdk/host";
import { isAbsolute } from "node:path";
import {
  detect,
  engines,
  build,
  install,
  location,
  type Engine,
} from "./tools";
export default function apply(ctx: HephHostContext) {
  let installer: AbortController | undefined;
  const builds = new Map<
    string,
    { jobId: string; controller: AbortController }
  >();
  let phase = "idle",
    log = "";
  const status = () => ({ phase, log });
  const tools = () =>
    detect(
      ctx.storage.readJson<Engine>("engine"),
      ctx.storage.readJson<string>("tinytex"),
    );
  function rpc<T>(name: string, fn: (input: T) => unknown) {
    ctx.rpc.register({
      method: "latex." + name,
      handler: (raw) => fn(raw as T),
    });
  }
  rpc("detect", tools);
  rpc("engine", ({ engine }: { engine: Engine }) => {
    if (!engines.includes(engine)) throw Error("INVALID_ENGINE");
    ctx.storage.writeJson("engine", engine);
    return tools();
  });
  rpc("installStatus", status);
  rpc("cancelInstall", () => {
    installer?.abort();
    return status();
  });
  rpc("installTinyTex", ({ confirmed }: { confirmed: boolean }) => {
    if (confirmed !== true || installer) throw Error("CONFIRM_INSTALL");
    installer = new AbortController();
    const signal = AbortSignal.any([
      installer.signal,
      AbortSignal.timeout(900000),
    ]);
    phase = "running";
    log = "";
    void install(location(), signal, (s) => {
      log = (log + s).slice(-8000);
    })
      .then((bin) => {
        ctx.storage.writeJson("tinytex", bin);
        phase = "done";
      })
      .catch(() => {
        phase = signal.aborted ? "cancelled" : "failed";
      })
      .finally(() => {
        installer = undefined;
      });
    return status();
  });
  rpc(
    "cancelBuild",
    ({ workspaceId, jobId }: { workspaceId: string; jobId: string }) => {
      const job = builds.get(workspaceId);
      if (!jobId || !job || job.jobId !== jobId)
        throw Error("BUILD_UNAVAILABLE");
      job.controller.abort();
      return { jobId };
    },
  );
  rpc(
    "buildPdf",
    async ({
      workspaceId,
      threadId,
      file,
      jobId,
    }: {
      workspaceId: string;
      threadId?: string;
      file?: string;
      jobId: string;
    }) => {
      if (typeof jobId !== "string" || !jobId.trim() || builds.has(workspaceId))
        throw Error("BUILD_UNAVAILABLE");
      const controller = new AbortController();
      builds.set(workspaceId, { jobId, controller });
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(120000),
      ]);
      try {
        const { rootPath } = (await abortable(
          ctx.rpc.dispatch("workspace.resolveRoot", { workspaceId, threadId }),
          signal,
        )) as { rootPath: string };
        signal.throwIfAborted();
        if (!isAbsolute(rootPath)) throw Error("BUILD_UNAVAILABLE");
        return await build(rootPath, file, tools(), signal);
      } catch (e) {
        if (signal.aborted)
          throw Error(controller.signal.aborted ? "CANCELLED" : "TIMEOUT");
        throw e;
      } finally {
        builds.delete(workspaceId);
      }
    },
  );
  return () => {
    installer?.abort();
    for (const job of builds.values()) job.controller.abort();
  };
}
