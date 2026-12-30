"use strict"

// 拦截 @opencode/plugin 与 @opencode/ui，使 gui/init.js 可在纯 Node 下被 require（无需宿主）。
// 仅用于测试；真实运行时由 OpenCode 提供这两个模块。

const Module = require("module")
const path = require("path")

function makeUi() {
  const names = [
    "box", "row", "col", "frame", "text", "button", "field", "select", "slider",
    "segmented", "switch", "settingsList", "settingsRow", "icon", "iconButton",
    "spacer", "divider", "openInButton", "canvas", "video",
  ]
  const ui = {}
  for (const n of names) {
    ui[n] = function (props, children) {
      return { __ui: n, props: props || {}, children: children }
    }
  }
  ui.hex = function (s) {
    return "hex(" + s + ")"
  }
  return ui
}

let cached = null

/** 加载 gui/init.js（带模块 mock），返回 { mod, ui }。多次调用返回同一缓存。 */
function load() {
  if (cached) return cached
  const ui = makeUi()
  const pluginMock = {
    defineWindow: function (fn) {
      return { __defineWindow: fn }
    },
  }
  const origLoad = Module._load
  Module._load = function (request) {
    if (request === "@opencode/plugin") return pluginMock
    if (request === "@opencode/ui") return ui
    return origLoad.apply(this, arguments)
  }
  try {
    const initPath = path.join(__dirname, "..", "gui", "init.js")
    const mod = require(initPath)
    cached = { mod: mod, ui: ui, pluginMock: pluginMock }
  } finally {
    Module._load = origLoad
  }
  return cached
}

module.exports = { load: load, makeUi: makeUi }