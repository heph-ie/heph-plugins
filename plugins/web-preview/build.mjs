import { build } from "esbuild";
import { buildPlugin } from "../../tools/build-plugin.mjs";
await buildPlugin(build, {
  host: "src/host-plugin.ts",
  hostOptions: {
    define: {
      "process.env.WS_NO_BUFFER_UTIL": "true",
      "process.env.WS_NO_UTF_8_VALIDATE": "true",
    },
    minify: true,
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  },
});
