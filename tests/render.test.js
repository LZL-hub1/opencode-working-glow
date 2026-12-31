"use strict"

const assert = require("assert")
const { test } = require("./harness")
const { load } = require("./mock")

function makeSignal() {
  let v = 0
  return {
    Version: function () {
      return v
    },
    Fire: function () {
      v++
    },
    Connect: function () {
      return { Disconnect: function () {} }
    },
  }
}

function makeConn() {
  return {
    Connect: function () {
      return { Disconnect: function () {} }
    },
  }
}

function makeEditor() {
  let text = ""
  return {
    Text: function () {
      return text
    },
    SetText: function (t) {
      text = String(t)
    },
    Changed: makeConn(),
  }
}

function makeCtx(sessionsList) {
  const stores = {}
  const services = {
    Store: {
      Value: function (name, def) {
        if (!stores[name]) {
          let val = def
          const listeners = []
          stores[name] = {
            Get: function () {
              return val
            },
            Set: function (v) {
              val = v
              for (let i = 0; i < listeners.length; i++) listeners[i](v)
            },
            Changed: {
              Connect: function (fn) {
                listeners.push(fn)
                return { Disconnect: function () {} }
              },
            },
          }
        }
        return stores[name]
      },
    },
    Sessions: {
      List: function () {
        return sessionsList || []
      },
      Routed: function () {
        return null
      },
      Get: function () {
        return null
      },
      Changed: makeConn(),
      RoutedChanged: makeConn(),
    },
    Theme: {
      Resolve: function () {
        return "#FFFFFF"
      },
      IsDark: function () {
        return false
      },
      Changed: makeConn(),
    },
    Dialog: { Open: function () {}, Close: function () {} },
    App: { ReducedMotionChanged: makeConn() },
    I18n: {
      T: function (k) {
        return k
      },
      Locale: function () {
        return { id: "zh-CN" }
      },
      Changed: makeConn(),
    },
    Toast: { Info: function () {}, Error: function () {} },
  }
  const slots = []
  const pages = []
  const dialogs = []
  const ctx = {
    GetService: function (n) {
      const s = services[n]
      if (!s) throw new Error("unknown service " + n)
      return s
    },
    CreateSignal: makeSignal,
    CreateEditor: makeEditor,
    AddSlot: function (d) {
      slots.push(d)
      return { Withdraw: function () {} }
    },
    AddSettingsPage: function (d) {
      pages.push(d)
      return { Withdraw: function () {} }
    },
    AddDialog: function (d) {
      dialogs.push(d)
      return { Withdraw: function () {} }
    },
    Disposing: makeConn(),
  }
  return { ctx: ctx, slots: slots, pages: pages, dialogs: dialogs, stores: stores }
}

function makeView() {
  return {
    Memo: function (key, ver, fn) {
      return fn()
    },
    Handler: function (fn) {
      return fn
    },
    reducedMotion: false,
    dark: false,
  }
}

function boot(sessionsList) {
  const mod = load().mod
  assert.ok(mod && typeof mod.__defineWindow === "function", "defineWindow 已注册")
  const h = makeCtx(sessionsList)
  mod.__defineWindow(h.ctx)
  assert.strictEqual(h.pages.length, 1, "应注册 1 个设置页")
  assert.strictEqual(h.dialogs.length, 1, "应注册 1 个取色弹窗")
  assert.ok(h.slots.length >= 1, "至少注册 1 个 slot")
  return h
}

test("空闲（无会话）：slot / 设置页 / 弹窗渲染都不抛异常", function () {
  const h = boot([])
  const view = makeView()
  assert.doesNotThrow(function () {
    h.slots[0].render(view)
  }, "slot 渲染")
  const pageNode = h.pages[0].render(view)
  assert.ok(pageNode && pageNode.__ui, "设置页返回节点")
  const dialogNode = h.dialogs[0].render(view)
  assert.ok(dialogNode && dialogNode.__ui, "弹窗返回节点")
})

test("有 busy 会话：slot 渲染出光晕节点", function () {
  const h = boot([{ id: "root", status: "busy" }])
  const node = h.slots[0].render(makeView())
  assert.ok(node && node.__ui, "busy 时返回光晕容器节点")
})

test("reducedMotion 下渲染不抛异常", function () {
  const h = boot([{ id: "root", status: "busy" }])
  const view = makeView()
  view.reducedMotion = true
  const node = h.slots[0].render(view)
  assert.ok(node === null || (node && node.__ui), "reducedMotion 渲染结果合法")
})

test("alertOnly=1 时仅告警：普通 busy 不显示光晕", function () {
  const h = boot([{ id: "root", status: "busy" }])
  // 通过 Store 把 alertOnly 设为 1（在定义前设置 store 值更稳妥，这里直接操作已建 store）
  const alertStore = h.stores.alertOnly
  assert.ok(alertStore, "alertOnly store 已创建")
  alertStore.Set(1)
  const node = h.slots[0].render(makeView())
  assert.strictEqual(node, null, "alertOnly 下普通 busy 应隐藏")
})
test("语言设置：默认简体中文，并可选 English / 跟随 OpenCode", function () {
  const h = boot([])
  assert.ok(h.stores.lang, "lang store 已创建")
  const text = JSON.stringify(h.pages[0].render(makeView()))
  assert.ok(text.includes("简体中文"), "包含简体中文选项")
  assert.ok(text.includes("English"), "包含 English 选项")
  assert.ok(text.includes("跟随 OpenCode"), "包含跟随 OpenCode 选项")
  assert.strictEqual(h.pages[0].title, "思考光晕", "默认页面标题为中文")
})

test("语言切换：设置页与文案实时按新语言重新注册", function () {
  const h = boot([])
  const pagesBefore = h.pages.length
  h.stores.lang.Set("en")
  assert.strictEqual(h.pages.length, pagesBefore + 1, "切换语言后设置页重新注册")
  const page = h.pages[h.pages.length - 1]
  assert.strictEqual(page.title, "Working Glow", "页面标题切为英文")
  const text = JSON.stringify(page.render(makeView()))
  assert.ok(text.includes("Glow color"), "页面正文切为英文")
  h.stores.lang.Set("zh-CN")
  const last = h.pages[h.pages.length - 1]
  assert.strictEqual(last.title, "思考光晕", "切回中文后标题恢复中文")
})
