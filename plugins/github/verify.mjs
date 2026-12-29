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
assert.equal(entry.path, "plugins/github");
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
const methods = [];
const host = await import("./" + manifest.host);
host.default({ rpc: { register: (s) => methods.push(s.method) } });
assert.equal(new Set(methods).size, 5);
globalThis.__HEPH_RUNTIME__ = { react, jsxRuntime, reactDOMClient, icons };
const client = await import("./" + manifest.client);
const slots = {};
client.default({
  workbench: { subscribe() {}, getSnapshot: () => ({}) },
  ui: { register: (kind, spec) => (slots[kind] = spec) },
});
assert.equal(slots.inspectorTab.id, "heph.github.panel");
assert.equal(slots.rightEdgeAction.id, "heph.github.toggle");
assert.equal(slots.command.id, "heph.github.open");
console.log(
  "Verified SDK manifest, catalog metadata, assets, host RPCs and client slots",
);
