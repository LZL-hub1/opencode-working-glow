"use strict"

const assert = require("assert")
const { test } = require("./harness")
const { load } = require("./mock")

const T = load().mod.__test

test("readNumberClamped 夹紧与兜底", function () {
  assert.strictEqual(T.readNumberClamped(50, 100, 0, 100), 50)
  assert.strictEqual(T.readNumberClamped(150, 100, 0, 100), 100)
  assert.strictEqual(T.readNumberClamped(-5, 100, 0, 100), 0)
  assert.strictEqual(T.readNumberClamped("50", 100, 0, 100), 50)
  assert.strictEqual(T.readNumberClamped(50.6, 100, 0, 100), 51) // 四舍五入
  assert.strictEqual(T.readNumberClamped("abc", 7, 0, 10), 7)
  assert.strictEqual(T.readNumberClamped(undefined, 7, 0, 10), 7)
  assert.strictEqual(T.readNumberClamped(NaN, 7, 0, 10), 7)
})

test("alertOnly 读取：数值/字符串夹紧到 0/1", function () {
  assert.strictEqual(T.readNumberClamped(1, 0, 0, 1), 1)
  assert.strictEqual(T.readNumberClamped(0, 0, 0, 1), 0)
  assert.strictEqual(T.readNumberClamped("1", 0, 0, 1), 1)
  assert.strictEqual(T.readNumberClamped(5, 0, 0, 1), 1) // 夹紧
  assert.strictEqual(T.readNumberClamped(-3, 0, 0, 1), 0) // 夹紧
  assert.strictEqual(T.readNumberClamped(undefined, 0, 0, 1), 0) // 默认关闭
})

test("loop 常量全部通过严格校验", function () {
  assert.ok(T.validateLoop(T.LOOPS.breath), "breath")
  assert.ok(T.validateLoop(T.LOOPS.flowBase), "flowBase")
  assert.ok(T.validateLoop(T.LOOPS.alert), "alert")
  assert.strictEqual(T.LOOPS.bands.length, 3)
  for (const l of T.LOOPS.bands) assert.ok(T.validateLoop(l), "band loop " + l)
})

test("validateLoop 拒绝非法格式", function () {
  const bad = [
    "",
    "blink:4.4", // 缺 low
    "blink:4.4:0.62:extra", // 多段
    "blink:4.4:0.62s", // 带单位后缀
    "blink:4.4:1.2", // low 越界
    "blink:4.4:-0.1", // low 负数
    "blink:0:0.5", // 周期为 0
    "blink:abc:0.5", // 周期非数字
    "pulse:4:0.5", // 非 blink
    "blink:4.4:0.5.6", // low 非法数字
  ]
  for (const b of bad) assert.strictEqual(T.validateLoop(b), false, "应拒绝: " + b)
  assert.strictEqual(T.validateLoop(null), false)
  assert.strictEqual(T.validateLoop(undefined), false)
  assert.strictEqual(T.validateLoop(123), false)
})