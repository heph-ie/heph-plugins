import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Ajv from "ajv/dist/2020.js";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDOMClient from "react-dom/client";
import * as icons from "lucide-react";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = read("heph-plugin.json");
const schema = read(
  "../../../codeg/packages/plugin-sdk/schemas/heph-plugin.v1.schema.json",
);
const validate = new Ajv({
  strict: false,
  formats: { uri: (value) => URL.canParse(value) },
}).compile(schema);
assert(validate(manifest), JSON.stringify(validate.errors));
const catalog = read("../../heph-catalog.json");
assert.equal(catalog.version, 1);
assert.equal(
  new Set(catalog.plugins.map((p) => p.id)).size,
  catalog.plugins.length,
);
const entry = catalog.plugins.find((p) => p.id === manifest.id);
assert.equal(entry.path, "plugins/latex");
for (const field of [
  "id",
  "version",
  "name",
  "nameZh",
  "kind",
  "author",
  "license",
  "description",
  "descriptionZh",
])
  assert.equal(entry[field], manifest[field]);
for (const path of [manifest.host, manifest.client, ...manifest.styles])
  assert(readFileSync(path).length);
const methods = [],
  tools = [],
  actions = [],
  slots = [];
const collect = (list) => ({ register: (item) => list.push(item) });
const host = await import("./" + manifest.host);
const dispose = await host.default({
  rpc: collect(methods),
  storage: { readJson: () => undefined },
  agentTools: collect(tools),
});
let language = "en";
globalThis.__HEPH_RUNTIME__ = {
  ui: {},
  react,
  jsxRuntime,
  reactDOMClient,
  icons,
};
const client = await import("./" + manifest.client);
client.default({
  workbench: { getSnapshot: () => ({ locale: language }) },
  actions: collect(actions),
  ui: {
    register: (kind, s) => {
      assert(s.id.startsWith(manifest.id + "."));
      if (kind !== "command") {
        assert.equal(s.getLabel(), s.title);
        language = "zh-CN";
        assert.notEqual(s.getLabel(), s.title);
        language = "en";
        assert.equal(s.getLabel(), s.title);
      }
      slots.push(kind);
    },
  },
});
assert.equal(manifest.id, "heph.latex");
const expected =
  "detect engine installStatus cancelInstall installTinyTex cancelBuild buildPdf";
assert.deepEqual(
  methods.map((m) => m.method).sort(),
  expected
    .split(" ")
    .map((m) => manifest.id.slice(5) + "." + m)
    .sort(),
);
assert.deepEqual(
  slots.sort(),
  ["command", "inspectorTab", "settingsPanel"].sort(),
);
assert.equal(tools.length, 0);
assert.deepEqual(actions, ["heph.latex.buildPdf"]);
await dispose?.();
console.log(
  manifest.id,
  "verified manifest, catalog, bundles,",
  methods.length,
  "RPCs,",
  tools.length,
  "tools,",
  slots.join(", "),
);
