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
assert.equal(entry.path, "plugins/forge");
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
process.env.HEPH_FORGE_SECRET_BACKEND = "file";
const methods = [],
  tools = [],
  providers = [],
  routes = [],
  actions = [],
  slots = [];
const collect = (list) => ({ register: (item) => list.push(item) });
const host = await import("./" + manifest.host);
const dispose = await host.default({
  rpc: collect(methods),
  storage: { dataDir: ".", readJson: () => undefined },
  http: collect(routes),
  gitCredentials: collect(providers),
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
assert.equal(manifest.id, "heph.forge");
const expected =
  "accounts save delete bind test sync overview detail checks create comment";
assert.deepEqual(
  methods.map((m) => m.method).sort(),
  expected
    .split(" ")
    .map((m) => manifest.id.slice(5) + "." + m)
    .sort(),
);
assert.deepEqual(
  slots.sort(),
  ["command", "inspectorTab", "settingsPanel", "rightEdgeAction"].sort(),
);

assert.equal(providers[0].id, manifest.id);
assert.equal(routes[0].method, "POST");
assert.deepEqual(
  tools.map((t) => t.name).sort(),
  "overview change_request_detail issue_detail failed_checks create_change_request comment sync_status"
    .split(" ")
    .map((k) => "forge_" + k)
    .sort(),
);
for (const tool of tools) {
  const schema = tool.inputJsonSchema;
  new Ajv({ strict: false }).compile(schema);
  function check(v) {
    if (!v || typeof v !== "object") return;
    for (const [key, value] of Object.entries(v)) {
      if (key === "pattern") assert.doesNotMatch(value, /\(\?|\\[1-9]/);
      check(value);
    }
  }
  check(schema);
  if (tool.risk === "confirm") {
    assert.equal(tool.roleScope, "lead");
    assert.equal(typeof tool.prepare, "function");
  }
}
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
