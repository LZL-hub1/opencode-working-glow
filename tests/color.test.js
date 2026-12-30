"use strict"

const assert = require("assert")
const { test } = require("./harness")
const { load } = require("./mock")

const T = load().mod.__test

test("rgbToHex 基本转换", function () {
  assert.strictEqual(T.rgbToHex([255, 138, 0]), "#FF8A00")
  assert.strictEqual(T.rgbToHex([0, 0, 0]), "#000000")
})

test("parseHex 只接受 6 位，拒绝 3 位简写与非法字符", function () {
  assert.deepStrictEqual(T.parseHex("#00ff00"), [0, 255, 0])
  assert.deepStrictEqual(T.parseHex("112233"), [17, 34, 51])
  assert.strictEqual(T.parseHex("#00F"), null) // 3 位简写不接受
  assert.strictEqual(T.parseHex("xyzxyz"), null)
  assert.strictEqual(T.parseHex(123), null)
})

test("parseHexLoose 接受 8 位（忽略 alpha）", function () {
  assert.deepStrictEqual(T.parseHexLoose("#11223344"), [17, 34, 51])
  assert.deepStrictEqual(T.parseHexLoose("#112233"), [17, 34, 51])
})

test("normalizeColor 非法输入回退默认色", function () {
  assert.strictEqual(T.normalizeColor("#00ff00"), "#00FF00")
  assert.strictEqual(T.normalizeColor("not-a-color"), T.DEFAULT_COLOR)
  assert.strictEqual(T.normalizeColor(undefined), T.DEFAULT_COLOR)
})

test("HSV 转换与往返", function () {
  assert.deepStrictEqual(T.rgbToHsv(255, 0, 0), { h: 0, s: 1, v: 1 })
  assert.deepStrictEqual(T.hsvToRgb(0, 1, 1), [255, 0, 0])
  assert.deepStrictEqual(T.hsvToRgb(120, 1, 1), [0, 255, 0])
  const c = [12, 200, 130]
  const hsv = T.rgbToHsv(c[0], c[1], c[2])
  assert.deepStrictEqual(T.hsvToRgb(hsv.h, hsv.s, hsv.v), c)
})

test("mixWhite 端点", function () {
  assert.deepStrictEqual(T.mixWhite([0, 0, 0], 0), [0, 0, 0])
  assert.deepStrictEqual(T.mixWhite([0, 0, 0], 1), [255, 255, 255])
  assert.deepStrictEqual(T.mixWhite([255, 255, 255], 0.5), [255, 255, 255])
})

test("对比度：黑/白约 21:1，相同色 1:1", function () {
  const b = T.relativeLuminance([0, 0, 0])
  const w = T.relativeLuminance([255, 255, 255])
  assert.ok(Math.abs(T.contrastRatio(b, w) - 21) < 0.01)
  assert.ok(Math.abs(T.contrastRatio(b, b) - 1) < 1e-9)
})