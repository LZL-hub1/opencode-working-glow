"use strict"

// 极简测试框架：不依赖任何第三方库。

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed++
    console.log("  \u2713 " + name)
  } catch (e) {
    failed++
    failures.push({ name: name, error: e })
    console.log("  \u2717 " + name)
    console.log("    " + (e && e.message ? e.message : e))
  }
}

function summary() {
  console.log("")
  console.log("Totals: " + passed + " passed, " + failed + " failed")
  if (failed) {
    console.log("Failures:")
    for (const f of failures) console.log("  - " + f.name + ": " + (f.error && f.error.message))
    process.exitCode = 1
  }
  return failed === 0
}

module.exports = { test, summary }