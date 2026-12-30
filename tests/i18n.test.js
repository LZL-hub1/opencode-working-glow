"use strict"

const assert = require("assert")
const path = require("path")
const { test } = require("./harness")
const { load } = require("./mock")

const T = load().mod.__test

const zh = require(path.join(__dirname, "..", "gui", "locales", "zh-CN.json"))
const en = require(path.join(__dirname, "..", "gui", "locales", "en.json"))

function keys(o) {
  return Object.keys(o).sort()
}

test("locales zh-CN 与 en 的 key 完全一致", function () {
  assert.deepStrictEqual(keys(zh), keys(en))
})

test("内置词典与 locales/*.json 的 key 完全一致（zh-CN / en）", function () {
  assert.deepStrictEqual(keys(T.MESSAGES["zh-CN"]), keys(zh))
  assert.deepStrictEqual(keys(T.MESSAGES["en"]), keys(en))
})

test("locales 与内置词典的取值一致", function () {
  for (const k of keys(zh)) assert.strictEqual(zh[k], T.MESSAGES["zh-CN"][k], "zh " + k)
  for (const k of keys(en)) assert.strictEqual(en[k], T.MESSAGES["en"][k], "en " + k)
})

test("未使用占位符的 key 无遗漏（关键 key 存在）", function () {
  for (const k of ["glow.title", "glow.picker.title", "glow.status.running", "glow.status.permission", "glow.status.question", "glow.effect.breath"]) {
    assert.ok(zh[k] != null, "zh 缺少 " + k)
    assert.ok(en[k] != null, "en 缺少 " + k)
  }
})

test("interpolate 替换 {name} 参数", function () {
  assert.strictEqual(T.interpolate("颜色 {color}", { color: "#FF0000" }), "颜色 #FF0000")
  assert.strictEqual(T.interpolate("无参数", {}), "无参数")
  assert.strictEqual(T.interpolate("缺 {x}", {}), "缺 {x}") // 缺值保留占位
  assert.strictEqual(T.interpolate(null, { x: 1 }), null)
})