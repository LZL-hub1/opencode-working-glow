"use strict"

/*
 * opencode-working-glow（思考光晕）— OpenCode Desktop 2.6.0+ 新 GUI 插件格式
 *
 * 插件清单为同目录 plugin.toml（contract 1.21）；本文件是窗口半区入口（CommonJS）：
 *   module.exports = plugin.defineWindow((ctx) => { ... })
 *
 * 功能：
 *   - 当前会话运行（busy / waiting-permission）时，在窗口底部显示自下而上的光晕；
 *   - 权限请求等待（waiting-permission）时光晕固定变红 #FF3B30，不跟随自定义颜色；
 *   - 设置页（设置 › 思考光晕）可调整颜色、亮度（0–100%）与大小（50–150%），
 *     并提供自绘取色弹窗（2D 饱和度/明度取色区 + 色相条 + HEX/RGB 输入框）；
 *   - 三个全局 store（color / brightness / size）由宿主自动持久化（SQLite），重启后保持。
 *
 * 约束：只 require("@opencode/plugin") 与 require("@opencode/ui")；render 全部同步；
 * 无 DOM、无 setTimeout/setInterval、无网络/进程能力；所有颜色均为合法 #RRGGBB / #RRGGBBAA。
 */

const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

// ---------- 常量 ----------

const DEFAULT_COLOR = "#FF8A00" // 默认光晕颜色（橙），也是非法颜色输入的回退值
const ALERT_COLOR = "#FF3B30" // 权限请求等待时的固定红色，不跟随自定义色
const BASE_HEIGHT = 140 // size = 100% 时的光晕高度（逻辑像素）
const BRIGHTNESS_DEFAULT = 100 // 亮度默认值（百分比）
const SIZE_DEFAULT = 100 // 大小默认值（百分比）
const SIZE_MIN = 50
const SIZE_MAX = 150

// 渐变基线透明度（从底到顶 4 个色标）；brightness = 100% 时与旧版观感一致
const LIGHT_BASELINE = [0.22, 0.14, 0.05, 0]
const DARK_BASELINE = [0.20, 0.12, 0.04, 0]

// 取色弹窗几何
const SV_W = 300
const SV_H = 200 // 饱和度/明度取色区
const HUE_W = 300
const HUE_H = 14 // 色相条
const PICKER_KNOB = 12 // 取色圈直径
const SLIDER_W = 220
const SLIDER_H = 24
const SLIDER_KNOB = 14 // 设置页滑块轨道与钮

const HUE_STOPS = ["#FF0000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#FF00FF", "#FF0000"]

// ---------- 颜色纯函数（HEX / RGB / HSV）----------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function clamp01(v) {
  return clamp(v, 0, 1)
}

function byte(v) {
  return clamp(Math.round(v), 0, 255)
}

function toHex2(v) {
  return byte(v).toString(16).toUpperCase().padStart(2, "0")
}

function rgbToHex(rgb) {
  return "#" + toHex2(rgb[0]) + toHex2(rgb[1]) + toHex2(rgb[2])
}

/** 解析 #RRGGBB / RRGGBB（仅 6 位，不接受 3 位简写——逐字符输入时简写会劫持输入框）；非法返回 null。 */
function parseHex(text) {
  if (typeof text !== "string") return null
  let t = text.trim()
  if (t.charCodeAt(0) === 35) t = t.slice(1) // '#'
  if (!/^[0-9a-fA-F]{6}$/.test(t)) return null
  return [parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16)]
}

/** 规范化为 #RRGGBB 大写；非法输入回退默认色。 */
function normalizeColor(value) {
  const rgb = typeof value === "string" ? parseHex(value) : null
  return rgb ? rgbToHex(rgb) : DEFAULT_COLOR
}

/** RGB(0-255) -> HSV（h 0–360 已归一化，s/v 0–1）。 */
function rgbToHsv(r, g, b) {
  const rn = clamp01(r / 255)
  const gn = clamp01(g / 255)
  const bn = clamp01(b / 255)
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
    if (h >= 360) h -= 360 // h = 360 归一化为 0
  }
  return { h: h, s: max <= 0 ? 0 : d / max, v: max }
}

/** HSV（h 0–360，s/v 0–1）-> RGB(0-255)，四舍五入并夹紧。 */
function hsvToRgb(h, s, v) {
  let hh = typeof h === "number" && isFinite(h) ? h % 360 : 0
  if (hh < 0) hh += 360
  const ss = clamp01(s)
  const vv = clamp01(v)
  const c = vv * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = vv - c
  let r = 0
  let g = 0
  let b = 0
  if (hh < 60) {
    r = c
    g = x
  } else if (hh < 120) {
    r = x
    g = c
  } else if (hh < 180) {
    g = c
    b = x
  } else if (hh < 240) {
    g = x
    b = c
  } else if (hh < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  return [byte((r + m) * 255), byte((g + m) * 255), byte((b + m) * 255)]
}

/** "#RRGGBB" + alpha(0-1) -> ui.hex("#RRGGBBAA")。 */
function withAlpha(hex, alpha) {
  return ui.hex(hex + toHex2(clamp01(alpha) * 255))
}

/** 光晕渐变的 4 个色标（从底到顶）。 */
function glowStops(baseHex, brightnessPct, dark) {
  const b = clamp01(brightnessPct / 100)
  const baseline = dark ? DARK_BASELINE : LIGHT_BASELINE
  const stops = []
  for (let i = 0; i < baseline.length; i++) stops.push(withAlpha(baseHex, baseline[i] * b))
  return stops
}

/** size 百分比 -> 光晕高度。 */
function glowHeight(sizePct) {
  return Math.max(1, Math.round(BASE_HEIGHT * sizePct / 100))
}

// ---------- 插件窗口半区 ----------

module.exports = plugin.defineWindow(function (ctx) {
  const Store = ctx.GetService("Store")
  const Sessions = ctx.GetService("Sessions")
  const Theme = ctx.GetService("Theme")
  const Dialog = ctx.GetService("Dialog")

  const colorStore = Store.Value("color", DEFAULT_COLOR)
  const brightnessStore = Store.Value("brightness", BRIGHTNESS_DEFAULT)
  const sizeStore = Store.Value("size", SIZE_DEFAULT)

  // 插件自己的重绘信号：所有界面改动都 Fire 它，渲染用 redraw.Version() 做 memo 版本。
  const redraw = ctx.CreateSignal()

  // ---- 读取（带兜底与夹紧）----

  function readColor() {
    return normalizeColor(colorStore.Get())
  }

  function readNumber(store, fallback, lo, hi) {
    const raw = store.Get()
    let n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN
    if (typeof n !== "number" || !isFinite(n)) n = fallback
    return clamp(Math.round(n), lo, hi)
  }

  function readBrightness() {
    return readNumber(brightnessStore, BRIGHTNESS_DEFAULT, 0, 100)
  }

  function readSize() {
    return readNumber(sizeStore, SIZE_DEFAULT, SIZE_MIN, SIZE_MAX)
  }

  // ---- 刷新：store / 会话 / 主题变化都触发重绘 ----

  colorStore.Changed.Connect(function () {
    redraw.Fire()
  })
  brightnessStore.Changed.Connect(function () {
    redraw.Fire()
  })
  sizeStore.Changed.Connect(function () {
    redraw.Fire()
  })
  Sessions.Changed.Connect(function () {
    redraw.Fire()
  })
  Sessions.RoutedChanged.Connect(function () {
    redraw.Fire()
  })
  Theme.Changed.Connect(function () {
    redraw.Fire()
  })

  // ---- 取色弹窗状态（草稿不写 store，点「完成」才提交）----

  let pickerOpen = false
  let previewColor = null // 草稿色 "#RRGGBB"；弹窗打开期间用于实时预览
  let draft = { h: 0, s: 1, v: 1 } // 草稿 HSV
  let syncingInputs = false // 同步回写输入框时置位，防止 Editor.Changed 递归

  const hexEditor = ctx.CreateEditor("")
  const redEditor = ctx.CreateEditor("")
  const greenEditor = ctx.CreateEditor("")
  const blueEditor = ctx.CreateEditor("")

  function draftRgb() {
    return hsvToRgb(draft.h, draft.s, draft.v)
  }

  function draftHex() {
    return rgbToHex(draftRgb())
  }

  /**
   * 把草稿同步回 4 个输入框（带递归防护）。
   * source 为本次编辑来源（"hex"/"r"/"g"/"b"/null）：跳过正在编辑的那个输入框，
   * 不回写它（否则逐字符输入 `#00F` 会被 3 位简写展开劫持、输入 `#00FF00` 中途被改写）；
   * null（拖拽取色区/色相条/打开弹窗/完成保存）同步全部。
   */
  function syncInputs(source) {
    syncingInputs = true
    try {
      const rgb = draftRgb()
      if (source !== "hex") hexEditor.SetText(draftHex())
      if (source !== "r") redEditor.SetText(String(rgb[0]))
      if (source !== "g") greenEditor.SetText(String(rgb[1]))
      if (source !== "b") blueEditor.SetText(String(rgb[2]))
    } finally {
      syncingInputs = false
    }
  }

  /** 草稿变化后统一提交：更新预览色、同步输入框并请求重绘。值未变时直接返回（收敛，防回环）。 */
  function commitDraft(source) {
    const hex = draftHex()
    if (hex === previewColor) return
    previewColor = hex
    syncInputs(source)
    redraw.Fire()
  }

  /** 用 RGB 更新草稿（来自 HEX / RGB 输入框），source 为编辑来源。 */
  function applyDraftRgb(rgb, source) {
    draft = rgbToHsv(rgb[0], rgb[1], rgb[2])
    commitDraft(source)
  }

  /** 用 HSV 更新草稿（来自取色区 / 色相条拖拽），同步全部输入框。 */
  function applyDraftHsv(h, s, v) {
    draft = { h: typeof h === "number" && isFinite(h) ? h : 0, s: clamp01(s), v: clamp01(v) }
    commitDraft(null)
  }

  function openPicker() {
    const current = readColor()
    const rgb = parseHex(current) || [255, 138, 0]
    draft = rgbToHsv(rgb[0], rgb[1], rgb[2])
    previewColor = current
    pickerOpen = true
    syncInputs(null)
    redraw.Fire()
    Dialog.Open("glow-color-picker")
  }

  /** 关闭弹窗；save 为 true 时把草稿写入 store。幂等：未打开时直接返回。 */
  function closePicker(save) {
    if (!pickerOpen) return
    if (save) {
      const hex = typeof previewColor === "string" && parseHex(previewColor) ? previewColor : draftHex()
      colorStore.Set(hex)
      // 完成保存前把四个输入框统一规范化为最终保存的有效色（清除输入过程中的非法残留文本）
      syncInputs(null)
    }
    pickerOpen = false
    previewColor = null
    Dialog.Close() // 若宿主已因 Esc / 点击外部关闭，这里是安全的空操作
    redraw.Fire()
  }

  // 输入框变化：即时解析并更新草稿与预览（不写 store）；非法输入忽略该次。
  // 更新草稿时不回写正在编辑的那个输入框（见 syncInputs 的 source 参数）。
  hexEditor.Changed.Connect(function (text) {
    if (!pickerOpen || syncingInputs) return
    const rgb = parseHex(typeof text === "string" ? text : hexEditor.Text())
    if (!rgb) return
    applyDraftRgb(rgb, "hex")
  })

  function onRgbInput(editor, index, source) {
    return function (text) {
      if (!pickerOpen || syncingInputs) return
      const t = typeof text === "string" ? text.trim() : editor.Text().trim()
      if (!/^\d{1,3}$/.test(t)) return
      const n = parseInt(t, 10)
      if (!isFinite(n) || n < 0 || n > 255) return
      const rgb = draftRgb()
      rgb[index] = n
      applyDraftRgb(rgb, source)
    }
  }

  redEditor.Changed.Connect(onRgbInput(redEditor, 0, "r"))
  greenEditor.Changed.Connect(onRgbInput(greenEditor, 1, "g"))
  blueEditor.Changed.Connect(onRgbInput(blueEditor, 2, "b"))

  // ---- 渲染辅助 ----

  function isDark(view) {
    try {
      return !!view.dark || Theme.IsDark() === true
    } catch (e) {
      return !!view.dark
    }
  }

  /** 预览中的光晕颜色：弹窗打开时用草稿色，否则用 store 颜色。 */
  function previewBase(stored) {
    return pickerOpen && typeof previewColor === "string" && previewColor.length > 0 ? previewColor : stored
  }

  /**
   * 连续滑块：轨道 surface-3、已填充部分 accent、圆形滑块钮。
   * fx 为当前值在轨道上的比例（0-1）；onDrag 用 e.fx 即时写 store。
   */
  function sliderControl(view, key, fx, onDrag) {
    const f = clamp01(fx)
    const fillW = Math.max(0, Math.round(f * SLIDER_W))
    const knobX = Math.round(f * (SLIDER_W - SLIDER_KNOB))
    return ui.box(
      {
        key: key,
        w: SLIDER_W,
        h: SLIDER_H,
        fill: "surface-3",
        radius: 999,
        cursor: "pointer",
        clip: true,
        onDrag: view.Handler(onDrag),
      },
      [
        ui.box({ key: key + "-fill", pin: { left: 0, top: 0, bottom: 0 }, w: fillW, fill: "accent" }),
        ui.box({
          key: key + "-knob",
          pin: { left: knobX, top: 5 },
          w: SLIDER_KNOB,
          h: SLIDER_KNOB,
          radius: 999,
          fill: "accent",
          border: "bg-base",
        }),
      ]
    )
  }

  function resetButton(disabled, onPress) {
    return ui.button({ key: "reset", text: "重置", variant: "ghost", size: "small", disabled: disabled, onPress: onPress })
  }

  // ---- 窗口底部光晕（覆盖层特效槽）----

  ctx.AddSlot({
    id: "glow",
    at: "window.overlay",
    render: function (view) {
      return view.Memo("glow-layer", redraw.Version(), function () {
        const session = Sessions.Routed()
        const active =
          !!session && (session.busy === true || session.status === "busy" || session.status === "waiting-permission")
        const alert = !!session && session.status === "waiting-permission"
        const previewing = pickerOpen && typeof previewColor === "string" && previewColor.length > 0
        if (!active && !previewing) return null
        // 颜色优先级：取色预览 > 权限红 > 自定义色
        const base = previewing ? previewColor : alert ? ALERT_COLOR : readColor()
        const stops = glowStops(base, readBrightness(), isDark(view))
        const h = glowHeight(readSize())
        return ui.box({ w: "full", h: "full", key: "glow-layer" }, [
          ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: h, gradient: stops, angle: 0, key: "glow" }),
        ])
      })
    },
  })

  // ---- 设置页 ----

  function previewCard(view, base, bright, sz) {
    return ui.box(
      { key: "glow-preview", w: "full", h: 120, fill: "surface-1", border: "border-weak", radius: 8, clip: true },
      [
        ui.box(
          {
            key: "glow-preview-glow",
            pin: { left: 0, right: 0, bottom: 0 },
            h: glowHeight(sz),
            gradient: glowStops(base, bright, isDark(view)),
            angle: 0,
          }
        ),
      ]
    )
  }

  function colorControl(view, current) {
    return ui.row({ key: "glow-color-controls", gap: 8, align: "center" }, [
      ui.box({
        key: "glow-swatch",
        w: 26,
        h: 26,
        radius: 6,
        fill: ui.hex(current),
        border: "border-strong",
        cursor: "pointer",
        label: "当前光晕颜色 " + current,
        onPress: view.Handler(function () {
          openPicker()
        }),
      }),
      ui.text(current, { key: "glow-swatch-hex", mono: true, size: 12, color: "text-weak" }),
      ui.button({
        key: "glow-pick",
        text: "选择颜色…",
        variant: "neutral",
        size: "small",
        onPress: view.Handler(function () {
          openPicker()
        }),
      }),
      resetButton(current === DEFAULT_COLOR, view.Handler(function () {
        colorStore.Set(DEFAULT_COLOR)
      })),
    ])
  }

  function brightnessControl(view, value) {
    return ui.row({ key: "glow-brightness-controls", gap: 8, align: "center" }, [
      sliderControl(view, "glow-brightness-slider", value / 100, function (e) {
        if (typeof e.fx !== "number" || !isFinite(e.fx)) return
        brightnessStore.Set(Math.round(clamp01(e.fx) * 100))
      }),
      ui.text(value + "%", { key: "glow-brightness-value", tabular: true, size: 12, color: "text-weak", w: 40 }),
      resetButton(value === BRIGHTNESS_DEFAULT, view.Handler(function () {
        brightnessStore.Set(BRIGHTNESS_DEFAULT)
      })),
    ])
  }

  function sizeControl(view, value) {
    return ui.row({ key: "glow-size-controls", gap: 8, align: "center" }, [
      sliderControl(view, "glow-size-slider", (value - SIZE_MIN) / (SIZE_MAX - SIZE_MIN), function (e) {
        if (typeof e.fx !== "number" || !isFinite(e.fx)) return
        sizeStore.Set(Math.round(SIZE_MIN + clamp01(e.fx) * (SIZE_MAX - SIZE_MIN)))
      }),
      ui.text(value + "%", { key: "glow-size-value", tabular: true, size: 12, color: "text-weak", w: 40 }),
      resetButton(value === SIZE_DEFAULT, view.Handler(function () {
        sizeStore.Set(SIZE_DEFAULT)
      })),
    ])
  }

  ctx.AddSettingsPage({
    id: "working-glow",
    title: "思考光晕",
    description: "调整会话运行时光晕的颜色、亮度和大小。",
    render: function (view) {
      return view.Memo("glow-settings", redraw.Version(), function () {
        const stored = readColor()
        const bright = readBrightness()
        const sz = readSize()
        const base = previewBase(stored)
        return ui.col({ key: "glow-settings-root", gap: 16, w: "full", maxW: 720 }, [
          previewCard(view, base, bright, sz),
          ui.settingsList({ key: "glow-settings-list", w: "full" }, [
            ui.settingsRow(
              { id: "glow-color", title: "光晕颜色", description: "权限请求等待时光晕固定显示红色，不跟随此颜色。" },
              colorControl(view, stored)
            ),
            ui.settingsRow({ id: "glow-brightness", title: "亮度", description: "0–100%" }, brightnessControl(view, bright)),
            ui.settingsRow({ id: "glow-size", title: "大小", description: "50–150%" }, sizeControl(view, sz)),
          ]),
        ])
      })
    },
  })

  // ---- 自绘取色弹窗 ----

  function rgbField(label, editor) {
    return ui.col({ key: "picker-rgb-" + label, gap: 4 }, [
      ui.text(label, { key: "picker-rgb-label-" + label, size: 12, color: "text-weak" }),
      ui.field({ key: "picker-rgb-field-" + label, editor: editor, w: 94 }),
    ])
  }

  ctx.AddDialog({
    id: "glow-color-picker",
    title: "选择自定义照明颜色",
    render: function (view) {
      return view.Memo("glow-picker", redraw.Version(), function () {
        const hueHex = rgbToHex(hsvToRgb(draft.h, 1, 1))
        // 选择圈 / 色相钮位置（中心对准，夹紧在区域内）
        const sx = clamp(Math.round(draft.s * SV_W) - PICKER_KNOB / 2, 0, SV_W - PICKER_KNOB)
        const sy = clamp(Math.round((1 - draft.v) * SV_H) - PICKER_KNOB / 2, 0, SV_H - PICKER_KNOB)
        const hx = clamp(Math.round((draft.h / 360) * HUE_W) - PICKER_KNOB / 2, 0, HUE_W - PICKER_KNOB)

        // 1) 2D 饱和度/明度取色区：底色为当前色相纯色，叠白→透明（横向）与透明→黑（纵向）
        const svArea = ui.box(
          {
            key: "picker-sv",
            w: SV_W,
            h: SV_H,
            fill: ui.hex(hueHex),
            radius: 8,
            clip: true,
            cursor: "crosshair",
            onDrag: view.Handler(function (e) {
              if (typeof e.fx !== "number" || typeof e.fy !== "number" || !isFinite(e.fx) || !isFinite(e.fy)) return
              applyDraftHsv(draft.h, clamp01(e.fx), 1 - clamp01(e.fy))
            }),
          },
          [
            ui.box({
              key: "picker-sv-white",
              pin: { left: 0, top: 0, right: 0, bottom: 0 },
              gradient: [ui.hex("#FFFFFFFF"), ui.hex("#FFFFFF00")],
              angle: 90,
            }),
            ui.box({
              key: "picker-sv-black",
              pin: { left: 0, top: 0, right: 0, bottom: 0 },
              gradient: [ui.hex("#00000000"), ui.hex("#000000FF")],
              angle: 180,
            }),
            ui.box({
              key: "picker-sv-dot",
              pin: { left: sx, top: sy },
              w: PICKER_KNOB,
              h: PICKER_KNOB,
              radius: 999,
              border: ui.hex("#FFFFFF"),
              borderWidth: 2,
              fill: ui.hex("#00000000"),
            }),
          ]
        )

        // 2) 色相条：红→黄→绿→青→蓝→品红→红
        const hueBar = ui.box(
          {
            key: "picker-hue",
            w: HUE_W,
            h: HUE_H,
            radius: 999,
            clip: true,
            cursor: "pointer",
            gradient: HUE_STOPS.map(function (c) {
              return ui.hex(c)
            }),
            angle: 90,
            onDrag: view.Handler(function (e) {
              if (typeof e.fx !== "number" || !isFinite(e.fx)) return
              applyDraftHsv(clamp01(e.fx) * 360, draft.s, draft.v)
            }),
          },
          [
            ui.box({
              key: "picker-hue-dot",
              pin: { left: hx, top: 1 },
              w: PICKER_KNOB,
              h: PICKER_KNOB,
              radius: 999,
              border: ui.hex("#FFFFFF"),
              borderWidth: 2,
              fill: ui.hex(hueHex),
            }),
          ]
        )

        // 3) 颜色模型 / 输入区：RGB 标签 + HEX 框 + 红/绿/蓝数字框
        const inputs = ui.col({ key: "picker-inputs", gap: 10, w: SV_W }, [
          ui.row({ key: "picker-hex-row", gap: 8, align: "center" }, [
            ui.text("RGB", { key: "picker-model-label", size: 12, color: "text-weak" }),
            ui.field({ key: "picker-hex-field", editor: hexEditor, placeholder: "#RRGGBB", mono: true, w: 120 }),
          ]),
          ui.row({ key: "picker-rgb-row", gap: 8 }, [
            rgbField("红", redEditor),
            rgbField("绿", greenEditor),
            rgbField("蓝", blueEditor),
          ]),
        ])

        // 4) 底部按钮行（靠右）
        const actions = ui.row({ key: "picker-actions", gap: 8, justify: "end", w: SV_W }, [
          ui.button({
            key: "picker-cancel",
            text: "取消",
            variant: "neutral",
            onPress: view.Handler(function () {
              closePicker(false)
            }),
          }),
          ui.button({
            key: "picker-done",
            text: "完成",
            variant: "primary",
            onPress: view.Handler(function () {
              closePicker(true)
            }),
          }),
        ])

        return ui.col({ key: "picker-root", gap: 14, pad: 20, w: SV_W + 40 }, [svArea, hueBar, inputs, actions])
      })
    },
    onDismiss: function () {
      closePicker(false) // Esc / 点击外部：不写 store；closePicker 自身幂等
    },
  })
})