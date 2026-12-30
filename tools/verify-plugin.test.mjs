import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyTools } from "./verify-plugin.mjs";
test("checks nested MCP dialects and RE2 patterns", () => {
  const check = (schema) =>
    verifyTools([
      { inputJsonSchema: { $defs: { test: { anyOf: [{ items: schema }] } } } },
    ]);
  check({ pattern: "\\S" });
  assert.throws(() => check({ $schema: "draft" }), /Remove/);
  assert.throws(() => check({ patternProperties: { "^(?!bad)": {} } }));
  assert.throws(() => check({ pattern: "(a)\\1" }));
});
