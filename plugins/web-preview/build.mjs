import { build } from "esbuild";
const runtime = {
  react: "react",
  "react/jsx-runtime": "jsxRuntime",
  "react-dom": "reactDOM",
  "react-dom/client": "reactDOMClient",
  "@heph/ui": "ui",
  "lucide-react": "icons",
};
await build({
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

await build({
  entryPoints: ["src/host-plugin.ts"],
  outfile: "dist/host.js",
  bundle: true,
  format: "esm",
  platform: "node",
  minify: true,
  target: "node22",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
