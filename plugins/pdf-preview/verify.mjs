import Ajv from "ajv/dist/2020.js"
import formats from "ajv-formats"
import { readFileSync, readdirSync } from "node:fs"
import assert from "node:assert/strict"
const read = (path) => JSON.parse(readFileSync(path, "utf8"))
const ajv = new Ajv({ strict: false })
formats(ajv)
const valid = ajv.validate(read(process.argv[2]), read("heph-plugin.json"))
assert(valid, ajv.errorsText())
assert(!Object.keys(read("package.json").dependencies ?? {}).length)
console.log("Manifest valid, zero runtime dependencies")
for (const name of [
  "client.js",
  "client.css",
  "pdf.worker.min.mjs",
  "cmaps",
  "standard_fonts",
  "wasm",
]) {
  const copied = ["cmaps", "standard_fonts", "wasm"].includes(name)
  const files = copied
    ? readdirSync("node_modules/pdfjs-dist/" + name).map((f) => name + "/" + f)
    : [name]
  let bytes = 0
  for (const file of files) {
    const data = readFileSync("dist/" + file)
    assert(data.length, file)
    if (copied || file.endsWith(".mjs"))
      assert(
        data.equals(
          readFileSync(
            "node_modules/pdfjs-dist/" + (copied ? "" : "build/") + file,
          ),
        ),
        file,
      )
    bytes += data.length
  }
  assert(bytes > 0)
  console.log(name, files.length, "files", bytes, "bytes")
}
