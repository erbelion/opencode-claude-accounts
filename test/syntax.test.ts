import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { test } from "node:test"

// OpenCode loads the .ts files by stripping types, without a full TypeScript
// compile. Check every source file survives that and parses as an ES module.
// (This catches syntax such as parameter properties or enums, which can't be stripped.)
const FILES = ["src/index.ts", "src/rpc.ts", "src/usage.ts", "gui/init.ts", "gui/format.ts"]

for (const file of FILES) {
  test(`${file} parses after type stripping`, () => {
    const js = stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" })
    assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", "--input-type=module"], { input: js, stdio: "pipe" }))
  })
}
