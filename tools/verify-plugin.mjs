import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

export function verifyTools(tools) {
  const patterns = [];
  function check(node) {
    if (!node || typeof node !== "object") return;
    assert(!Object.hasOwn(node, "$schema"), "Remove $schema from MCP schema");
    if (typeof node.pattern === "string") patterns.push(node.pattern);
    if (node.patternProperties)
      patterns.push(...Object.keys(node.patternProperties));
    for (const child of Object.values(node)) check(child);
  }
  for (const tool of tools) check(tool.inputJsonSchema);
  for (const pattern of patterns) new RegExp(pattern, "u");
  if (patterns.length)
    execFileSync(
      "go",
      ["run", fileURLToPath(new URL("./check-re2.go", import.meta.url))],
      { input: JSON.stringify(patterns), stdio: "pipe" },
    );
}

export async function verifyPlugin({
  name,
  expected,
  expectedSlots,
  expectedTools = [],
  expectedActions = [],
}) {
  const require = createRequire(resolve("package.json"));
  const Ajv = require("ajv/dist/2020.js").default;
  const [react, jsxRuntime, reactDOMClient, icons] = [
    "react",
    "react/jsx-runtime",
    "react-dom/client",
    "lucide-react",
  ].map((id) => require(id));
  const load = (path) => import(pathToFileURL(resolve(path)));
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
  assert.equal(entry.path, "plugins/" + name);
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
  if (name === "forge") process.env.HEPH_FORGE_SECRET_BACKEND = "file";
  const methods = [],
    tools = [],
    providers = [],
    routes = [],
    actions = [],
    slots = [];
  const collect = (list) => ({ register: (item) => list.push(item) });
  const host = await load(manifest.host);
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
  const client = await load(manifest.client);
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
  assert.equal(manifest.id, "heph." + name);
  assert.deepEqual(
    methods.map((m) => m.method).sort(),
    expected
      .split(" ")
      .map((m) => manifest.id.slice(5) + "." + m)
      .sort(),
  );
  assert.deepEqual(slots.sort(), expectedSlots.sort());
  assert.deepEqual(actions, expectedActions);
  if (name === "forge") {
    assert.equal(providers[0].id, manifest.id);
    assert.equal(routes[0].method, "POST");
  }
  assert.deepEqual(tools.map((t) => t.name).sort(), expectedTools.sort());
  verifyTools(tools);
  for (const tool of tools) {
    new Ajv({ strict: false }).compile(tool.inputJsonSchema);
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
}
