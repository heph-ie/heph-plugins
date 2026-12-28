import { cpSync } from "node:fs"
import { defineConfig } from "vite"

// Resolve shared modules against the same React instance as the workbench.
const shared = new Map([
  ["react", "react"],
  ["react/jsx-runtime", "jsxRuntime"],
  ["react-dom", "reactDOM"],
  ["react-dom/client", "reactDOMClient"],
  ["lucide-react", "icons"],
  ["@heph/ui", "ui"],
])
export default defineConfig({
  base: "./",
  plugins: [
    {
      name: "heph-runtime",
      apply: "build",
      enforce: "pre",
      resolveId(id) {
        if (shared.has(id)) return "\0host:" + id
      },
      load(id) {
        if (id.startsWith("\0host:"))
          return {
            code:
              "export default globalThis.__HEPH_RUNTIME__." +
              shared.get(id.slice(6)),
            syntheticNamedExports: true,
          }
      },
      writeBundle() {
        for (const path of [
          "build/pdf.worker.min.mjs",
          "cmaps",
          "standard_fonts",
          "wasm",
          "LICENSE",
        ]) {
          cpSync(
            "node_modules/pdfjs-dist/" + path,
            "dist/" + path.replace("build/", ""),
            { recursive: true },
          )
        }
      },
    },
  ],
  build: {
    target: "esnext",
    lib: {
      entry: "src/client.tsx",
      formats: ["es"],
      fileName: () => "client.js",
      cssFileName: "client",
    },
  },
})
