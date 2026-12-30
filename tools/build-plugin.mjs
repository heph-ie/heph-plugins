import { isBuiltin } from "node:module";
export async function buildPlugin(
  build,
  { host = "src/host.ts", hostOptions = {} } = {},
) {
  const runtime = {
    react: "react",
    "react/jsx-runtime": "jsxRuntime",
    "react-dom": "reactDOM",
    "react-dom/client": "reactDOMClient",
    "@heph/ui": "ui",
    "lucide-react": "icons",
  };
  await bundle({
    entryPoints: ["src/client.tsx"],
    outfile: "dist/client.js",
    bundle: true,
    format: "esm",
    jsx: "automatic",
    minify: true,
    plugins: [
      {
        name: "heph-runtime",
        setup(b) {
          b.onResolve({ filter: /.*/ }, ({ path }) =>
            Object.hasOwn(runtime, path)
              ? { path, namespace: "host" }
              : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: "host" }, ({ path }) => ({
            contents:
              "module.exports = globalThis.__HEPH_RUNTIME__." + runtime[path],
          }));
        },
      },
    ],
  });
  await bundle({
    entryPoints: [host],
    outfile: "dist/host.js",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    ...hostOptions,
  });

  async function bundle(options) {
    const { metafile } = await build({ ...options, metafile: true });
    for (const output of Object.values(metafile.outputs)) {
      for (const dep of output.imports) {
        if (
          dep.external &&
          !(options.platform === "node" && isBuiltin(dep.path))
        )
          throw Error("Unexpected runtime dependency: " + dep.path);
      }
    }
  }
}
