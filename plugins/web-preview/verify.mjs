import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDOMClient from "react-dom/client";
import * as icons from "lucide-react";
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const m = read("heph-plugin.json");
assert.equal(
  read("../../heph-catalog.json").plugins.find((p) => p.id === m.id).path,
  "plugins/web-preview",
);
for (const path of m.styles) assert(readFileSync(path).length);
globalThis.__HEPH_RUNTIME__ = { react, jsxRuntime, reactDOMClient, icons };
const slots = [],
  tools = [];
const dispose = (await import("./" + m.host)).default({
  http: { register() {} },
  agentTools: { register: (t) => tools.push(t) },
});
(await import("./" + m.client)).default({
  ui: { register: (k) => slots.push(k) },
});
assert.deepEqual(slots.sort(), ["command", "filePreviewer", "inspectorTab"]);
import { verifyTools } from "../../tools/verify-plugin.mjs";
assert.equal(tools.length, 8);
verifyTools(tools);
dispose();
console.log(
  "Web Preview verified catalog, bundles,",
  tools.length,
  "tools and",
  slots.length,
  "slots",
);
