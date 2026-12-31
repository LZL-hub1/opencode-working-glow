"use strict"

/*
 * opencode-working-glow（思考光晕）v1.3.3 — OpenCode Desktop 2.6.4+ 新 GUI 插件格式
 *
 * 插件清单为同目录 plugin.toml（contract 1.22）；本文件是窗口半区入口（CommonJS）：
 *   module.exports = plugin.defineWindow((ctx) => { ... })
 *
 * 功能：
 *   - 当前窗口内任意会话（含后台运行、未打开标签页，跨已连接 server）任务进行期间，
 *     窗口底部始终显示自下而上的光晕；全部任务结束后淡出隐藏；
 *   - 状态语义：busy=普通色；waiting-permission=固定红 #FF3B30 快节奏告警脉冲（D）；
 *     waiting-question=固定浅红 #FF7A70（透明度 ×0.8，用用户选择的动效）；idle/error 隐藏；
 *   - 动态效果用户可选（effect store）：breath 柔光呼吸（默认）/ flow 横向流光 / bands 多任务光带；
 *   - 设置页（设置 › 思考光晕）可调整颜色、亮度（0–100%）、大小（50–150%）与动态效果，
 *     并提供自绘取色弹窗（2D 饱和度/明度取色区 + 色相条 + HEX/RGB 输入框）；
 *   - 按当前主题背景自动做对比度补偿（渲染色与背景对比度 ≥3:1，store 保存值不变）；
 *   - 六个全局 store（color / brightness / size / effect / alertOnly / lang）由宿主自动持久化（SQLite）。
 *   - 界面语言可选：简体中文（默认）/ English / 跟随 OpenCode，切换后实时生效。
 *
 * 约束：只 require("@opencode/plugin") 与 require("@opencode/ui")；render 全部同步；
 * 无 DOM、无浏览器定时器 API、无网络/进程能力；所有颜色均为合法 #RRGGBB / #RRGGBBAA。
 * 淡入淡出与过渡动画只用宿主全局 task（task.delay / task.cancel，帧时钟，单位秒），
 * 空闲时不保留任何挂起任务；reducedMotion 时全部动画停用（静态渐变）。
 */

const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

// ---------- 常量 ----------

const DEFAULT_COLOR = "#FF8A00" // 默认光晕颜色（橙），也是非法颜色输入的回退值
const ALERT_COLOR = "#FF3B30" // 权限请求等待（waiting-permission）的固定红色，不跟随自定义色
const QUESTION_COLOR = "#FF7A70" // 等待提问（waiting-question）的固定浅红，明显比告警红浅/亮
const QUESTION_ALPHA = 0.8 // 等待提问态在正常基线之上再乘的不透明度系数
const BASE_HEIGHT = 100 // size = 100% 时的光晕高度（逻辑像素）
const BRIGHTNESS_DEFAULT = 100 // 亮度默认值（百分比）
const SIZE_DEFAULT = 100 // 大小默认值（百分比）
const SIZE_MIN = 50
const SIZE_MAX = 150

const EFFECT_DEFAULT = "breath" // 动态效果默认值
const EFFECT_VALUES = ["breath", "flow", "bands"] // 合法动态效果

const LANG_DEFAULT = "zh-CN" // 界面语言默认值：简体中文（不跟随宿主，避免宿主为英文时默认显示英文）
const LANG_VALUES = ["zh-CN", "en", "auto"] // zh-CN / en / auto（跟随 OpenCode 应用语言）

// 渐变基线透明度（从底到顶 4 个色标）。较 v1.2.0 降低了最强调的底边两档（最贴近输入框 / 状态栏），
// 配合基础高度从 140 → 100，避免明显盖住底部输入框与状态栏。
const LIGHT_BASELINE = [0.18, 0.11, 0.04, 0]
const DARK_BASELINE = [0.16, 0.10, 0.03, 0]

// 淡入淡出（presence 状态机）：总时长 0.24s，6 步，每步 0.04s
const FADE_STEPS = 6
const FADE_STEP_SECONDS = 0.04

// 原生 loop 动画字符串（reducedMotion 时不使用）。
// 宿主 parse_loop 规则：周期 <s> 必须是纯数字秒数（f64 可解析，不能带 "s" 单位后缀）；
// blink 的最低不透明度 low 必须在 [0,1]。
const LOOP_BREATH = "blink:4.4:0.62" // A：柔光呼吸，约 4.4 秒周期，最低 0.62 不透明度
const LOOP_FLOW_BASE = "blink:5.2:0.72" // B：流光的底层轻微呼吸
const LOOP_ALERT = "blink:1.4:0.45" // D：权限等待专用快节奏告警脉冲
const FLOW_HIGHLIGHT_ALPHA = 0.16 // 流光高光带峰值不透明度（× 亮度 × 总 alpha）
const FLOW_HIGHLIGHT_MIX = 0.55 // 高光带颜色向白色混合的比例

// B：横向流光的高光带——窄竖向柔光条由宿主 task.delay 步进更新 offset.x，
// 从窗口左边界外（-带宽）扫入，完全离开右边界后才重置循环。原生 slide 无法保证
// “屏外进、屏外出、重置无跳变”，故不用原生 loop。
// 扫描行程按窗口逻辑宽度自适应（见 flowTravel）：1920 宽约 40px/步、一圈约 3.7s；
// 更宽窗口（2560 / 3840）按同一周期分配更多像素位移，保证完整扫过、不在屏幕中间重置。
const FLOW_BAND_W = 280 // 高光带宽度（逻辑像素，240–320 区间）
const FLOW_TARGET_PERIOD = 3.7 // 期望一圈时长（秒）
const FLOW_STEP_SECONDS = 0.06 // 步进间隔（约 16.7fps，在 12–20fps 区间内）
const FLOW_STEPS = Math.round(FLOW_TARGET_PERIOD / FLOW_STEP_SECONDS) // 一圈步数（约 62）
const FLOW_FALLBACK_WIDTH = 1920 // 视图与 Windows.ParentBounds 都拿不到宽度时的基准宽度（常见 1920 逻辑像素窗口）
const STATIC_FLOW_X = 360 // reducedMotion / 预览等静态场景的高光带位置（1000–1920 窗口内均可见）
const PREVIEW_FLOW_X = 220 // 设置页预览卡内的静态高光带位置

// F：多任务光带（按活跃会话数 1/2/3 条，硬上限 3），高度/透明度/呼吸周期错峰
const BAND_SHAPES = [
  { hMul: 1.0, aMul: 1.0, loop: "blink:3.6:0.62" },
  { hMul: 0.66, aMul: 0.7, loop: "blink:4.4:0.55" },
  { hMul: 0.42, aMul: 0.5, loop: "blink:5.2:0.48" },
]
const BAND_MAX = 3

// 对比度补偿
const CONTRAST_TARGET = 3.0 // 普通色 / 浅红的最低对比度
const CONTRAST_TARGET_ALERT = 3.6 // 告警红目标略高，保证浅色主题下仍比等待提问浅红更深
const CONTRAST_MID_LUMA = 0.179 // 向黑与向白可获对比度相等处的背景亮度；两方向均可行时按背景明暗选向

// 取色弹窗几何（Windows / Chrome 风格：左侧预设色板 + 中间 2D 取色区 + 右侧竖向色相条）
const SV_W = 260
const SV_H = 200 // 饱和度/明度取色区
const HUE_W = 16
const HUE_H = SV_H // 竖向色相条高度
const PICKER_KNOB = 12 // 取色圈直径
const PALETTE_COLS = 3
const PALETTE_SWATCH = 22
const PALETTE_GAP = 4
// 预设色板（3 列 × 5 行，与 Chrome / Windows 取色器一致的常用色）
const PALETTE = [
  "#FFFFFF", "#D9D9D9", "#000000",
  "#FF0000", "#FF8C00", "#FFFF00",
  "#00FF00", "#008000", "#1F5C1F",
  "#B0E0E6", "#0000FF", "#000080",
  "#00FFFF", "#800080", "#FF00FF",
]
const PALETTE_W = PALETTE_COLS * PALETTE_SWATCH + (PALETTE_COLS - 1) * PALETTE_GAP
const PICKER_CONTENT_W = PALETTE_W + 12 + SV_W + 12 + HUE_W
const SLIDER_W = 220 // 设置页原生滑块宽度

const HUE_STOPS = ["#FF0000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#FF00FF", "#FF0000"]

// ---------- i18n 内置词典（作为 I18n 服务缺失 / 缺失 key 时的回退；与 gui/locales/*.json 同一组 key）----------

const MESSAGES = {
  "zh-CN": {
    "common.reset": "重置",
    "common.resetAll": "全部重置",
    "common.pickColor": "选择颜色…",
    "common.cancel": "取消",
    "common.done": "确定",
    "glow.title": "思考光晕",
    "glow.description": "调整会话运行时光晕的颜色、亮度、大小、动态效果与告警模式。",
    "glow.color.title": "光晕颜色",
    "glow.color.desc": "权限请求等待时光晕固定显示红色，等待提问固定浅红 #FF7A70，均不跟随此颜色；主题对比度补偿只影响渲染，不改变保存的颜色值。",
    "glow.color.current": "当前光晕颜色 {color}",
    "glow.brightness.title": "亮度",
    "glow.brightness.desc": "0–100%；设为 0 时完全关闭光晕（包括权限等待与取色预览）。",
    "glow.brightness.help": "亮度 0–100%",
    "glow.size.title": "大小",
    "glow.size.desc": "50–150%；size=100% 时光晕高约 100 逻辑像素（50%→50，150%→150）。",
    "glow.size.help": "大小 50–150%",
    "glow.effect.title": "动态效果",
    "glow.effect.desc": "运行中光晕的动效；权限等待使用独立的红色告警脉冲，不受此项影响。",
    "glow.effect.breath": "柔光呼吸",
    "glow.effect.flow": "横向流光",
    "glow.effect.bands": "多任务光带",
    "glow.alertOnly.title": "仅显示告警",
    "glow.alertOnly.desc": "开启后隐藏普通运行光晕，仅在权限等待 / 等待提问时显示；亮度为 0 仍是总开关。",
    "glow.alertOnly.off": "关闭",
    "glow.alertOnly.on": "仅告警",
    "glow.preview.hint": "预览为静态示意，实际动效在窗口底部显示。",
    "glow.color.saved": "光晕颜色已保存",
    "glow.settings.resetDone": "已恢复默认设置",
    "glow.picker.title": "选择光晕颜色",
    "glow.picker.rgb": "RGB",
    "glow.picker.hex": "HEX 颜色值",
    "glow.picker.red": "红",
    "glow.picker.green": "绿",
    "glow.picker.blue": "蓝",
    "glow.picker.fieldLabel": "{label} 分量 0–255",
    "glow.picker.sv": "饱和度 / 明度取色区（可用下方滑块键盘调节）",
    "glow.picker.hue": "色相条（可用下方滑块键盘调节）",
    "glow.picker.hueHelp": "色相 0–360",
    "glow.picker.satHelp": "饱和度 0–100%",
    "glow.picker.palette": "预设颜色",
    "glow.picker.eyedropper": "吸管取色",
    "glow.picker.eyedropperHint": "请在屏幕上点击要取的颜色（右键取消）",
    "glow.picker.eyedropperUnsupported": "当前环境不支持屏幕取色",
    "glow.picker.eyedropperCancelled": "未取到颜色",
    "glow.picker.swatchLabel": "选择颜色 {color}",
    "glow.lang.title": "语言",
    "glow.lang.desc": "设置页、取色弹窗与提示文案的语言；选择“跟随 OpenCode”时随应用语言自动切换。",
    "glow.lang.auto": "跟随 OpenCode",
    "glow.lang.zh": "简体中文",
    "glow.lang.en": "English",
    "glow.status.running": "运行中",
    "glow.status.permission": "等待权限",
    "glow.status.question": "等待提问",
    "glow.status.label": "思考光晕：{status}",
  },
  en: {
    "common.reset": "Reset",
    "common.resetAll": "Reset all",
    "common.pickColor": "Choose color…",
    "common.cancel": "Cancel",
    "common.done": "OK",
    "glow.title": "Working Glow",
    "glow.description": "Adjust the working glow's color, brightness, size, effect and alert mode.",
    "glow.color.title": "Glow color",
    "glow.color.desc": "While a permission waits the glow is fixed red, while a question waits it is light red #FF7A70; neither follows this color. Contrast compensation only affects rendering, not the saved value.",
    "glow.color.current": "Current glow color {color}",
    "glow.brightness.title": "Brightness",
    "glow.brightness.desc": "0–100%; 0 turns the glow off completely (including permission wait and picker preview).",
    "glow.brightness.help": "Brightness 0–100%",
    "glow.size.title": "Size",
    "glow.size.desc": "50–150%; at 100% the glow is about 100 logical pixels tall (50%→50, 150%→150).",
    "glow.size.help": "Size 50–150%",
    "glow.effect.title": "Effect",
    "glow.effect.desc": "Animation of the running glow; the permission wait uses its own red alert pulse regardless of this setting.",
    "glow.effect.breath": "Soft breath",
    "glow.effect.flow": "Horizontal flow",
    "glow.effect.bands": "Multi-task bands",
    "glow.alertOnly.title": "Alerts only",
    "glow.alertOnly.desc": "When on, hides the normal running glow and only shows it while a permission or question waits; brightness 0 is still the master switch.",
    "glow.alertOnly.off": "Off",
    "glow.alertOnly.on": "Alerts only",
    "glow.preview.hint": "Preview is a static hint; the real animation renders at the bottom of the window.",
    "glow.color.saved": "Glow color saved",
    "glow.settings.resetDone": "Settings reset to defaults",
    "glow.picker.title": "Choose glow color",
    "glow.picker.rgb": "RGB",
    "glow.picker.hex": "HEX value",
    "glow.picker.red": "Red",
    "glow.picker.green": "Green",
    "glow.picker.blue": "Blue",
    "glow.picker.fieldLabel": "{label} 0–255",
    "glow.picker.sv": "Saturation / value area (keyboard-adjustable via the sliders below)",
    "glow.picker.hue": "Hue bar (keyboard-adjustable via the slider below)",
    "glow.picker.hueHelp": "Hue 0–360",
    "glow.picker.satHelp": "Saturation 0–100%",
    "glow.picker.palette": "Preset colors",
    "glow.picker.eyedropper": "Eyedropper",
    "glow.picker.eyedropperHint": "Click the color on screen (right-click to cancel)",
    "glow.picker.eyedropperUnsupported": "Screen color picking is not available here",
    "glow.picker.eyedropperCancelled": "No color picked",
    "glow.picker.swatchLabel": "Use color {color}",
    "glow.lang.title": "Language",
    "glow.lang.desc": "Language for the settings page, color picker and hints; “Follow OpenCode” tracks the app language.",
    "glow.lang.auto": "Follow OpenCode",
    "glow.lang.zh": "简体中文",
    "glow.lang.en": "English",
    "glow.status.running": "Running",
    "glow.status.permission": "Waiting for permission",
    "glow.status.question": "Waiting for answer",
    "glow.status.label": "Working Glow: {status}",
  },
}

/** 简单 {name} 参数插值；无参数或非字符串时原样返回。 */
function interpolate(str, params) {
  if (typeof str !== "string" || !params) return str
  return str.replace(/\{(\w+)\}/g, function (m, k) {
    return params[k] != null ? String(params[k]) : m
  })
}

/** 数值读取：非数字 / 字符串数字兜底，四舍五入并夹紧到 [lo, hi]。亮度 / 大小 / alertOnly 共用。 */
function readNumberClamped(raw, fallback, lo, hi) {
  let n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN
  if (typeof n !== "number" || !isFinite(n)) n = fallback
  return clamp(Math.round(n), lo, hi)
}

/**
 * 严格校验宿主 loop 字符串（当前只用 blink）：形如 "blink:<周期秒>:<最低不透明度>"。
 * 周期必须是纯数字（f64 可解析、不带 "s" 等单位后缀）且 > 0；low 必须在 [0, 1]。非法返回 false。
 */
function validateLoop(loop) {
  if (typeof loop !== "string") return false
  const parts = loop.split(":")
  if (parts.length !== 3 || parts[0] !== "blink") return false
  if (!/^\d+(\.\d+)?$/.test(parts[1]) || !/^\d+(\.\d+)?$/.test(parts[2])) return false
  const period = Number(parts[1])
  const low = Number(parts[2])
  if (!isFinite(period) || !(period > 0)) return false
  if (!isFinite(low) || low < 0 || low > 1) return false
  return true
}

/**
 * 按状态分类计数。权限等待 / 等待提问覆盖子会话（含子代理）：任一会话处于该状态都计入，
 * 子代理等待权限时光晕同样变红/浅红。普通 busy 光带的条数按“根会话 / 用户可见会话”去重统计：
 * 子代理 / 子会话 busy 不会与父会话重复把条数顶到 3。
 * 会话对象字段以宿主 SessionInfo 为准（id / parentID / status / busy；parentID 指向父会话，空=根）。
 * 兼容旧字段名 parentId / parent_id；若完全拿不到父子字段，各会话按自身为根计数，自动降级为逐条计数。
 */
function aggregateSessions(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : []
  const byId = new Map()
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i]
    if (s && typeof s.id === "string") byId.set(s.id, s)
  }
  // 真实 SessionInfo 使用 parentID（大写 ID）；同时兼容测试/未来可能出现的 parentId / parent_id。
  function parentIdOf(s) {
    if (!s || typeof s !== "object") return ""
    if (typeof s.parentID === "string" && s.parentID) return s.parentID
    if (typeof s.parentId === "string" && s.parentId) return s.parentId
    if (typeof s.parent_id === "string" && s.parent_id) return s.parent_id
    return ""
  }
  // 追溯父链得到“根会话” id；父会话不在已知列表里时以当前节点作为有效根。
  function rootIdOf(s) {
    let cur = s
    let guard = 0
    let pid = parentIdOf(cur)
    while (cur && pid && guard < 64) {
      const parent = byId.get(pid)
      if (!parent) break
      cur = parent
      guard++
      pid = parentIdOf(cur)
    }
    return cur && typeof cur.id === "string" ? cur.id : s && typeof s.id === "string" ? s.id : ""
  }
  let alertCount = 0
  let questionCount = 0
  let busyCount = 0
  const busyRoots = new Set()
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i]
    if (!s) continue
    const st = typeof s.status === "string" ? s.status : ""
    if (st === "waiting-permission") alertCount++
    else if (st === "waiting-question") questionCount++
    else if (st === "busy" || (st === "" && s.busy === true)) {
      busyCount++
      busyRoots.add(rootIdOf(s))
    }
  }
  return {
    alertCount: alertCount,
    questionCount: questionCount,
    busyCount: busyCount,
    busySessionCount: busyCount,
    busyRootCount: busyRoots.size > 0 ? busyRoots.size : busyCount,
    activeCount: alertCount + questionCount + busyCount,
  }
}

// ---------- 颜色纯函数（HEX / RGB / HSV / 亮度对比度）----------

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

/** 解析 #RRGGBB / #RRGGBBAA（宿主 Theme.Resolve 返回 #RRGGBBAA）；8 位时取 RGB、忽略 alpha；非法返回 null。 */
function parseHexLoose(text) {
  if (typeof text !== "string") return null
  let t = text.trim()
  if (t.charCodeAt(0) === 35) t = t.slice(1) // '#'
  if (/^[0-9a-fA-F]{8}$/.test(t)) return [parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16)]
  return parseHex("#" + t)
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

/** RGB 向白色混合（f=0 原色，f=1 纯白），用于流光高光带的浅色。 */
function mixWhite(rgb, f) {
  const t = clamp01(f)
  return [byte(rgb[0] + (255 - rgb[0]) * t), byte(rgb[1] + (255 - rgb[1]) * t), byte(rgb[2] + (255 - rgb[2]) * t)]
}

// WCAG 相对亮度与对比度
function srgbLinear(v) {
  const c = v / 255
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function relativeLuminance(rgb) {
  return 0.2126 * srgbLinear(rgb[0]) + 0.7152 * srgbLinear(rgb[1]) + 0.0722 * srgbLinear(rgb[2])
}

function contrastRatio(lumaA, lumaB) {
  const hi = Math.max(lumaA, lumaB)
  const lo = Math.min(lumaA, lumaB)
  return (hi + 0.05) / (lo + 0.05)
}

/** 光晕渐变的 4 个色标（从底到顶）；alphaMul 为总不透明度乘子（淡入淡出 / 等待提问 ×0.8 / 光带分层）。 */
function glowStops(baseHex, brightnessPct, dark, alphaMul) {
  const b = clamp01(brightnessPct / 100) * clamp01(typeof alphaMul === "number" ? alphaMul : 1)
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
  const App = ctx.GetService("App")

  // 可选服务：取不到也不影响启动（I18n 缺失回退内置中文，Toast 缺失静默降级）
  function safeService(name) {
    try {
      return ctx.GetService(name) || null
    } catch (e) {
      return null
    }
  }
  const I18n = safeService("I18n")
  const Toast = safeService("Toast")
  const Windows = safeService("Windows")
  const Process = safeService("Process")

  const colorStore = Store.Value("color", DEFAULT_COLOR)
  const brightnessStore = Store.Value("brightness", BRIGHTNESS_DEFAULT)
  const sizeStore = Store.Value("size", SIZE_DEFAULT)
  const effectStore = Store.Value("effect", EFFECT_DEFAULT)
  const alertOnlyStore = Store.Value("alertOnly", 0) // 0=正常；1=只显示权限/提问告警
  const langStore = Store.Value("lang", LANG_DEFAULT) // zh-CN / en / auto

  /** 语言偏好读取：仅接受 zh-CN / en / auto，非法/缺失回退默认简体中文。 */
  function readLang() {
    const raw = langStore.Get()
    return typeof raw === "string" && LANG_VALUES.indexOf(raw) >= 0 ? raw : LANG_DEFAULT
  }

  // 插件自己的重绘信号：所有界面改动都 Fire 它，渲染用 redraw.Version() 做 memo 版本。
  const redraw = ctx.CreateSignal()

  // 独立的流光位移信号：每帧只 Fire 它，仅重算流光层（不触发会话轮询 / 外观重算）。
  const flowSignal = ctx.CreateSignal()

  // ---- i18n 与 Toast（取不到 I18n 服务时回退内置中文；缺失 key 依次回退中文、key 本身）----
  let locale = "zh-CN"
  function normLocale(l) {
    return typeof l === "string" && /^en/i.test(l) ? "en" : "zh-CN"
  }
  // 宿主 I18n.Locale() 返回对象（含 id，如 { id: "en" } / { id: "zh-CN" }），也兼容直接返回字符串。
  function localeId(raw) {
    if (typeof raw === "string") return raw
    if (raw && typeof raw === "object") {
      if (typeof raw.id === "string") return raw.id
      if (typeof raw.locale === "string") return raw.locale
    }
    return ""
  }
  function refreshLocale() {
    try {
      const pref = readLang()
      if (pref === "auto") {
        // 跟随 OpenCode 应用语言（取不到时保持中文）
        if (I18n && typeof I18n.Locale === "function") locale = normLocale(localeId(I18n.Locale()))
      } else {
        // 用户明确选择的语言，不受宿主语言影响
        locale = normLocale(pref)
      }
    } catch (e) {
      // 保持当前 locale
    }
  }
  refreshLocale()
  function t(key, params) {
    let out = null
    const pref = readLang()
    if (pref === "auto" && I18n && typeof I18n.T === "function") {
      // 仅“跟随 OpenCode”时优先用宿主 I18n；显式选语言时始终用插件内置词典，避免被宿主语言覆盖
      try {
        const r = I18n.T(key, params)
        if (typeof r === "string" && r && r !== key) out = r
      } catch (e) {
        // 回退内置词典
      }
    }
    if (out == null) {
      const d = MESSAGES[locale] || MESSAGES["zh-CN"]
      out = d && d[key] != null ? d[key] : MESSAGES["zh-CN"][key] != null ? MESSAGES["zh-CN"][key] : key
    }
    return interpolate(out, params)
  }
  function toastInfo(msg) {
    try {
      if (Toast && typeof Toast.Info === "function") Toast.Info(msg)
    } catch (e) {
      // Toast 不可用则静默降级
    }
  }

  // ---- 读取（带兜底与夹紧）----

  function readColor() {
    return normalizeColor(colorStore.Get())
  }

  function readNumber(store, fallback, lo, hi) {
    return readNumberClamped(store.Get(), fallback, lo, hi)
  }

  function readBrightness() {
    return readNumber(brightnessStore, BRIGHTNESS_DEFAULT, 0, 100)
  }

  function readSize() {
    return readNumber(sizeStore, SIZE_DEFAULT, SIZE_MIN, SIZE_MAX)
  }

  /** 动态效果读取：仅接受 breath/flow/bands，非法/缺失/非字符串一律回退 breath。 */
  function readEffect() {
    const raw = effectStore.Get()
    return typeof raw === "string" && EFFECT_VALUES.indexOf(raw) >= 0 ? raw : EFFECT_DEFAULT
  }

  /** alertOnly 读取：1 = 只显示权限 / 提问告警、隐藏普通运行光晕；其它一律视为 0（正常）。 */
  function readAlertOnly() {
    return readNumber(alertOnlyStore, 0, 0, 1) === 1
  }

  // ---- 信号连接：store / 会话 / 主题 / reducedMotion 变化都触发重绘 ----

  function connect(sig, fn) {
    try {
      if (sig && typeof sig.Connect === "function") sig.Connect(fn)
    } catch (e) {
      // 宿主缺少该信号时静默跳过，不影响其余功能
    }
  }

  connect(I18n && I18n.Changed, function () {
    refreshLocale()
    redraw.Fire()
    refreshRegistrations()
  })
  connect(colorStore.Changed, function () {
    redraw.Fire()
  })
  connect(brightnessStore.Changed, function () {
    redraw.Fire()
  })
  connect(sizeStore.Changed, function () {
    redraw.Fire()
  })
  connect(effectStore.Changed, function () {
    redraw.Fire()
  })
  connect(alertOnlyStore.Changed, function () {
    redraw.Fire()
  })
  connect(langStore.Changed, function () {
    refreshLocale()
    redraw.Fire()
    refreshRegistrations()
  })
  connect(Sessions.Changed, function () {
    redraw.Fire()
  })
  connect(Sessions.RoutedChanged, function () {
    redraw.Fire()
  })
  connect(Theme.Changed, function () {
    compCache.clear() // 主题变了，补偿结果缓存全部失效
    redraw.Fire()
  })
  connect(App && App.ReducedMotionChanged, function () {
    redraw.Fire()
  })

  // ---- 会话状态聚合（当前窗口所有会话，含后台/未打开标签页）----

  /** 当前窗口已知的全部会话；List 异常时回退为 [Routed()]（过滤空值）。 */
  function listSessions() {
    try {
      const list = Sessions.List({ server: "*" })
      if (Array.isArray(list)) {
        const out = []
        for (let i = 0; i < list.length; i++) if (list[i]) out.push(list[i])
        return out
      }
    } catch (e) {
      // 回退到 Routed
    }
    try {
      const routed = Sessions.Routed()
      return routed ? [routed] : []
    } catch (e) {
      return []
    }
  }


  // ---- 主题背景与对比度补偿（只影响渲染色，store 保存值不变）----

  function isDark(view) {
    try {
      return !!view.dark || Theme.IsDark() === true
    } catch (e) {
      return !!view.dark
    }
  }

  /** 解析主题语义 token 的实际颜色（#RRGGBB / #RRGGBBAA）；异常返回 null。 */
  function resolveThemeRgb(token) {
    try {
      const raw = Theme.Resolve(token)
      if (typeof raw === "string") {
        const rgb = parseHexLoose(raw)
        if (rgb) return rgb
      }
    } catch (e) {
      // 回退到 view.dark 推断
    }
    return null
  }

  /** 渲染背景：bg-base 的实际色；解析失败回退 view.dark 推断的近似色。 */
  function backgroundRgb(view) {
    const rgb = resolveThemeRgb("bg-base")
    if (rgb) return rgb
    return isDark(view) ? [17, 17, 17] : [244, 244, 244]
  }

  const compCache = new Map()

  /**
   * 补偿方向：按可达到的最大对比度选择——向黑极限 (bgL+0.05)/0.05，向白极限 1.05/(bgL+0.05)。
   * 只有一侧能达到目标时选该侧（中等偏亮背景如 #B3B3B3 向白永远到不了 3:1，必须向黑）；
   * 两侧都可行时按背景明暗选向（分界约 0.179，两方向极限相等处）。
   */
  function pickCompensationDirection(bgLuma, target) {
    const maxBlack = (bgLuma + 0.05) / 0.05
    const maxWhite = 1.05 / (bgLuma + 0.05)
    const canBlack = maxBlack >= target
    const canWhite = maxWhite >= target
    if (canBlack && canWhite) return bgLuma >= CONTRAST_MID_LUMA
    if (canBlack) return true
    if (canWhite) return false
    return maxBlack >= maxWhite // 目标过高时尽力逼近（本插件目标 ≤3.6 时不会发生）
  }

  /**
   * 对比度补偿：实际渲染色与背景对比度不足 target 时，保持色相只调明度——
   * 按可达到的最大对比度选定向黑（RGB 等比压暗）或向白（RGB 向白混合、降饱和度但保持色相）步进，
   * 直到 ≥ target（纯黑在深色主题下也能被提亮到可见；高明度色在中等偏暗背景也能被提亮）。
   * 已达标的颜色原样返回；store 中保存的颜色值绝不改动。
   */
  function compensateColor(hex, bg, target) {
    const key = hex + "|" + rgbToHex(bg) + "|" + target
    if (compCache.has(key)) return compCache.get(key)
    let out = hex
    const rgb = parseHex(hex) || parseHex(DEFAULT_COLOR)
    const bgLuma = relativeLuminance(bg)
    if (contrastRatio(relativeLuminance(rgb), bgLuma) < target) {
      const toBlack = pickCompensationDirection(bgLuma, target)
      let cur = [rgb[0], rgb[1], rgb[2]]
      for (let i = 0; i < 64; i++) {
        if (toBlack) {
          cur = [cur[0] * 0.92, cur[1] * 0.92, cur[2] * 0.92]
        } else {
          cur = [cur[0] + (255 - cur[0]) * 0.08, cur[1] + (255 - cur[1]) * 0.08, cur[2] + (255 - cur[2]) * 0.08]
        }
        if (contrastRatio(relativeLuminance(cur), bgLuma) >= target) break
      }
      out = rgbToHex(cur)
    }
    if (compCache.size > 128) compCache.clear()
    compCache.set(key, out)
    return out
  }

  // ---- 淡入淡出 presence 状态机（宿主 task.delay 步进，0.24s / 6 步 / 0.04s）----

  // presence: "hidden"（未挂载）| "fading-in" | "shown" | "fading-out"
  let presence = "hidden"
  let glowAlpha = 0 // 当前总不透明度（0-1）
  let fadeSeq = 0 // 递增序号：使过期/被取消的回调失效
  let fadeHandle = null // 当前挂起的 task.delay 句柄
  let fadeSnapshot = null // 淡出期间的外观快照（颜色/效果/层数沿用淡出开始时的样子）
  let lastShownAppearance = null // 最近一次活跃帧的外观；淡出开始时快照它，避免红色跳成橙色

  function taskAvailable() {
    return typeof task !== "undefined" && !!task && typeof task.delay === "function"
  }

  function hostDelay(seconds, fn) {
    try {
      return task.delay(seconds, fn)
    } catch (e) {
      return null
    }
  }

  /** 取消挂起的淡入淡出任务（句柄 cancel + 序号失效，双保险）。 */
  function cancelFadeTask() {
    fadeSeq++
    if (fadeHandle) {
      if (typeof task !== "undefined" && !!task && typeof task.cancel === "function") {
        try {
          task.cancel(fadeHandle)
        } catch (e) {
          // 句柄已失效时忽略
        }
      }
      fadeHandle = null
    }
  }

  /** 立即隐藏并清空状态（brightness=0 / reducedMotion / task 不可用时）。 */
  function forceHide() {
    cancelFadeTask()
    presence = "hidden"
    glowAlpha = 0
    fadeSnapshot = null
  }

  /** 从 from 到 to 的 6 步淡入/淡出；每步 Fire 重绘，完成时落定 presence。 */
  function startFade(from, to) {
    cancelFadeTask()
    const seq = fadeSeq
    let step = 0
    const tick = function () {
      if (seq !== fadeSeq) return // 已被新过渡取代，丢弃
      step++
      glowAlpha = clamp01(from + (to - from) * (step / FADE_STEPS))
      if (step >= FADE_STEPS) {
        presence = to >= 1 ? "shown" : "hidden"
        if (to < 1) fadeSnapshot = null
        fadeHandle = null
      }
      redraw.Fire()
      if (step < FADE_STEPS) fadeHandle = hostDelay(FADE_STEP_SECONDS, tick)
    }
    fadeHandle = hostDelay(FADE_STEP_SECONDS, tick)
  }

  /**
   * presence 状态机推进（在 glow 渲染的 Memo 内调用，版本变化时执行一次）。
   * app 为当前实时外观；淡出开始时快照它，淡出期间沿用，避免红色跳成橙色。
   */
  function updatePresence(targetVisible, reduced, app) {
    const animated = !reduced && taskAvailable()
    if (targetVisible) {
      if (presence === "hidden") {
        fadeSnapshot = null
        if (animated) {
          presence = "fading-in"
          glowAlpha = 0
          startFade(0, 1)
        } else {
          presence = "shown"
          glowAlpha = 1
        }
      } else if (presence === "fading-out") {
        // 淡出中途再次活跃：从当前透明度反向淡入，外观切回实时状态
        fadeSnapshot = null
        if (animated) {
          presence = "fading-in"
          startFade(glowAlpha, 1)
        } else {
          presence = "shown"
          glowAlpha = 1
          cancelFadeTask()
        }
      } else if (presence === "fading-in" && !animated) {
        presence = "shown"
        glowAlpha = 1
        cancelFadeTask()
      }
    } else {
      if (presence === "shown" || presence === "fading-in") {
        if (animated) {
          presence = "fading-out"
          fadeSnapshot = lastShownAppearance || app
          startFade(glowAlpha, 0)
        } else {
          forceHide()
        }
      } else if (presence === "fading-out" && !animated) {
        forceHide()
      }
    }
  }

  // ---- 横向流光扫描（task.delay 步进，仅 flow 可见且非 reducedMotion 时运行）----

  let flowOffset = -FLOW_BAND_W // 高光带当前 x（左边缘）；起点完全在窗口左边界外
  let flowSeq = 0 // 递增序号：取消/切换时使挂起回调失效
  let flowHandle = null // 当前挂起的 task.delay 句柄
  let flowRunning = false // 脚本是否在运行

  /** 取消流光扫描任务（句柄 cancel + 序号失效，双保险）；幂等。重置扫描起点，重显时从左边界外重新扫入。 */
  function stopFlow() {
    flowSeq++
    if (flowHandle) {
      if (typeof task !== "undefined" && !!task && typeof task.cancel === "function") {
        try {
          task.cancel(flowHandle)
        } catch (e) {
          // 句柄已失效时忽略
        }
      }
      flowHandle = null
    }
    flowRunning = false
    flowOffset = -FLOW_BAND_W
  }

  function widthFromBounds(b) {
    if (!b || typeof b !== "object") return 0
    const w = typeof b.width === "number" ? b.width : typeof b.w === "number" ? b.w : 0
    return isFinite(w) && w > 0 ? w : 0
  }

  // 读取窗口逻辑宽度：优先 view.workWidth / view.width；其次 Windows.ParentBounds()（真实窗口可能提供主窗口边界）；
  // 都不可用时回退 FLOW_FALLBACK_WIDTH（1920），避免典型 1920 窗口按 3840 扫描导致可见时间减半。
  function flowWidth(view) {
    try {
      if (view) {
        const w = typeof view.workWidth === "number" ? view.workWidth : view.width
        if (typeof w === "number" && isFinite(w) && w > 0) return w
      }
    } catch (e) {
      // 忽略异常并尝试下一个来源
    }
    try {
      if (Windows && typeof Windows.ParentBounds === "function") {
        const w = widthFromBounds(Windows.ParentBounds())
        if (w > 0) return w
      }
    } catch (e) {
      // 忽略异常并回退
    }
    return FLOW_FALLBACK_WIDTH
  }

  /** 一圈扫描的起点 / 终点 / 每步位移（按窗口宽度自适应；1920 宽时约 40px/步 ≈ 3.7 秒）。 */
  function flowTravel(view) {
    const start = -FLOW_BAND_W
    const end = flowWidth(view) + FLOW_BAND_W // 高光带左边缘到 end 即完全离开右边界
    return { start: start, end: end, stepPx: (end - start) / FLOW_STEPS }
  }

  /** 启动流光扫描步进（约 16.7fps，按宽度自适应每步位移，约 3.7s 一圈）；幂等。 */
  function startFlow(view) {
    if (flowRunning) return
    flowRunning = true
    flowSeq++
    const seq = flowSeq
    const travel = flowTravel(view)
    flowOffset = travel.start
    const tick = function () {
      if (seq !== flowSeq || !flowRunning) return // 已被取消/取代，丢弃
      flowOffset += travel.stepPx
      if (flowOffset >= travel.end) flowOffset = travel.start // 完全离开右边界后才重置（屏外，无跳变）
      flowSignal.Fire() // 只更新流光层，不重算会话 / 外观
      flowHandle = hostDelay(FLOW_STEP_SECONDS, tick)
    }
    flowHandle = hostDelay(FLOW_STEP_SECONDS, tick)
  }

  // ---- 取色弹窗状态（草稿不写 store，点「完成」才提交）----

  let pickerOpen = false
  let pickerOpenSeq = 0 // 递增序号：使已取消的延迟打开失效
  let pickerOpenHandle = null // 延迟打开弹窗的宿主 task.delay 句柄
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

  // ---- 屏幕吸管（仅用户点击“吸管取色”时启动一次短命 PowerShell：读取下一次鼠标左键处的屏幕像素，右键/超时取消）----
  const EYEDROPPER_PS = [
    "$ErrorActionPreference='Stop'",
    'Add-Type @"',
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class GlowPickNative {",
    "  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }",
    '  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);',
    '  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);',
    '  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);',
    '  [DllImport("gdi32.dll")] public static extern uint GetPixel(IntPtr hdc, int nXPos, int nYPos);',
    '  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);',
    "}",
    '"@',
    "function Down($k) { return (([GlowPickNative]::GetAsyncKeyState($k) -band 0x8000) -ne 0) }",
    "while (Down 1) { Start-Sleep -Milliseconds 15 }",
    "$deadline = (Get-Date).AddSeconds(30)",
    "while ((Get-Date) -lt $deadline) {",
    "  if (Down 2) { Write-Output 'CANCELLED'; exit 0 }",
    "  if (Down 1) {",
    "    $pt = New-Object GlowPickNative+POINT",
    "    [GlowPickNative]::GetCursorPos([ref]$pt) | Out-Null",
    "    $dc = [GlowPickNative]::GetDC([IntPtr]::Zero)",
    "    $c = [GlowPickNative]::GetPixel($dc, $pt.X, $pt.Y)",
    "    [GlowPickNative]::ReleaseDC([IntPtr]::Zero, $dc) | Out-Null",
    "    $r = [int]($c -band 0xFF); $g = [int](($c -shr 8) -band 0xFF); $b = [int](($c -shr 16) -band 0xFF)",
    "    Write-Output ('#{0:X2}{1:X2}{2:X2}' -f $r, $g, $b)",
    "    exit 0",
    "  }",
    "  Start-Sleep -Milliseconds 15",
    "}",
    "Write-Output 'TIMEOUT'",
  ].join("\n")

  let eyedropperArmed = false
  let eyedropperSeq = 0
  let eyedropperProc = null

  function cancelEyedropper() {
    eyedropperSeq++
    if (eyedropperProc) {
      try {
        if (typeof eyedropperProc.Kill === "function") eyedropperProc.Kill()
      } catch (e) {
        // 进程已退出则忽略
      }
      eyedropperProc = null
    }
    if (eyedropperArmed) {
      eyedropperArmed = false
      redraw.Fire()
    }
  }

  function startEyedropper() {
    if (eyedropperArmed) {
      cancelEyedropper()
      return
    }
    if (!Process || typeof Process.Spawn !== "function") {
      toastInfo(t("glow.picker.eyedropperUnsupported"))
      return
    }
    let proc = null
    try {
      proc = Process.Spawn({
        program: "powershell.exe",
        args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", EYEDROPPER_PS],
        timeout: 32,
      })
    } catch (e) {
      toastInfo(t("glow.picker.eyedropperUnsupported"))
      return
    }
    if (!proc) {
      toastInfo(t("glow.picker.eyedropperUnsupported"))
      return
    }
    eyedropperArmed = true
    eyedropperProc = proc
    const seq = ++eyedropperSeq
    let stdout = ""
    try {
      proc.Output.Connect(function (stream, text) {
        if (stream === "stdout") stdout += String(text)
      })
    } catch (e) {
      // 读不到输出时按未取到处理
    }
    toastInfo(t("glow.picker.eyedropperHint"))
    redraw.Fire()
    const finish = function () {
      if (seq !== eyedropperSeq) return
      eyedropperProc = null
      eyedropperArmed = false
      const m = /#[0-9a-fA-F]{6}/.exec(stdout)
      if (m) {
        const rgb = parseHex(m[0])
        if (rgb) applyDraftRgb(rgb, null)
      } else if (!/CANCELLED/.test(stdout)) {
        toastInfo(t("glow.picker.eyedropperCancelled"))
      }
      redraw.Fire()
    }
    try {
      if (typeof proc.WaitAsync === "function") proc.WaitAsync().then(finish, finish)
      else finish()
    } catch (e) {
      finish()
    }
  }

  function openPicker() {
    cancelEyedropper()
    const current = readColor()
    const rgb = parseHex(current) || [255, 138, 0]
    draft = rgbToHsv(rgb[0], rgb[1], rgb[2])
    previewColor = current
    pickerOpen = true
    syncInputs(null)
    redraw.Fire()
    // 延迟到下一帧再 Dialog.Open：点击「选择颜色…」/ 色块时，若同步打开弹窗，
    // 本次点击的抬起 / click 事件可能立即落到弹窗遮罩上触发 onDismiss，
    // 表现为取色器“一闪而过 / 打不开”。延迟约 60ms 可避开这次事件。
    cancelPendingOpen()
    const seq = ++pickerOpenSeq
    const doOpen = function () {
      if (!pickerOpen || seq !== pickerOpenSeq) return
      try {
        Dialog.Open("glow-color-picker")
      } catch (e) {
        // 打开失败时保持预览态，不崩溃
      }
    }
    if (taskAvailable()) {
      pickerOpenHandle = hostDelay(0.06, function () {
        pickerOpenHandle = null
        doOpen()
      })
      if (!pickerOpenHandle) doOpen() // 宿主 task 不可用时同步回退
    } else {
      doOpen()
    }
  }

  /** 取消尚未触发的延迟打开。 */
  function cancelPendingOpen() {
    pickerOpenSeq++
    if (pickerOpenHandle) {
      try {
        if (typeof task !== "undefined" && task && typeof task.cancel === "function") task.cancel(pickerOpenHandle)
      } catch (e) {
        // 句柄已失效时忽略
      }
      pickerOpenHandle = null
    }
  }

  /** 关闭弹窗；save 为 true 时把草稿写入 store。幂等：未打开时直接返回。 */
  function closePicker(save) {
    if (!pickerOpen) return
    cancelPendingOpen()
    cancelEyedropper()
    if (save) {
      const hex = typeof previewColor === "string" && parseHex(previewColor) ? previewColor : draftHex()
      colorStore.Set(hex)
      // 完成保存前把四个输入框统一规范化为最终保存的有效色（清除输入过程中的非法残留文本）
      syncInputs(null)
      toastInfo(t("glow.color.saved"))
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

  /** 预览中的光晕颜色：弹窗打开时用草稿色，否则用 store 颜色。 */
  function previewBase(stored) {
    return pickerOpen && typeof previewColor === "string" && previewColor.length > 0 ? previewColor : stored
  }

  /**
   * 当前外观（实时计算）：状态优先级 alert > question > normal（取色草稿仅在无告警/无提问时覆盖普通色），
   * 颜色做主题对比度补偿；alert 固定单层 D 脉冲，其余用用户选择的 A/B/F 效果。
   */
  function computeAppearance(counts, previewing, bright, sz, view) {
    let mode
    let baseHex
    if (counts.alertCount > 0) {
      mode = "alert"
      baseHex = ALERT_COLOR
    } else if (counts.questionCount > 0) {
      mode = "question"
      baseHex = QUESTION_COLOR
    } else {
      mode = "normal"
      baseHex = previewing && typeof previewColor === "string" && previewColor.length > 0 ? previewColor : readColor()
    }
    const bg = backgroundRgb(view)
    const base = compensateColor(baseHex, bg, mode === "alert" ? CONTRAST_TARGET_ALERT : CONTRAST_TARGET)
    const effect = mode === "alert" ? "alert" : readEffect()
    let layerCount = 1
    // 多任务光带按“根会话”活跃数分档（子代理不重复计数）；无父子信息时 busyRootCount 回退为逐条计数
    if (effect === "bands") layerCount = clamp(counts.busyRootCount || counts.busySessionCount || 1, 1, BAND_MAX)
    return {
      mode: mode,
      base: base,
      effect: effect,
      layerCount: layerCount,
      h: glowHeight(sz),
      bright: bright,
      alphaMul: mode === "question" ? QUESTION_ALPHA : 1,
      dark: isDark(view),
    }
  }

  /**
   * 由外观生成光晕层节点（同步、纯函数）。
   * reduced 时不带任何 loop（静态渐变）；alpha 为 presence 当前总不透明度；
   * flowX 为流光高光带的 x 位置（主光晕传脚本扫描的 flowOffset / 静态位置，预览卡传固定示意位置）。
   */
  function glowLayerNodes(app, reduced, alpha, flowX) {
    const total = clamp01(app.alphaMul) * clamp01(alpha)
    if (total <= 0) return []
    const mk = function (key, hMul, aMul, loop) {
      const props = {
        key: key,
        pin: { left: 0, right: 0, bottom: 0 },
        h: Math.max(1, Math.round(app.h * hMul)),
        gradient: glowStops(app.base, app.bright, app.dark, total * aMul),
        angle: 0,
      }
      if (!reduced && loop) props.loop = loop
      return ui.box(props)
    }
    if (app.effect === "alert") {
      // D：权限等待专用，固定红 + 快节奏告警脉冲，单层
      return [mk("glow-alert", 1, 1, LOOP_ALERT)]
    }
    if (app.effect === "flow") {
      // B：底层轻微呼吸 + 一条窄竖向柔光高光带沿水平方向扫过（脚本步进更新 offset.x，非原生 loop）
      const nodes = [mk("glow", 1, 1, LOOP_FLOW_BASE)]
      const lightHex = rgbToHex(mixWhite(parseHex(app.base) || [255, 255, 255], FLOW_HIGHLIGHT_MIX))
      const ha = FLOW_HIGHLIGHT_ALPHA * clamp01(app.bright / 100) * total
      nodes.push(
        ui.box({
          key: "glow-flow",
          pin: { left: 0, bottom: 0 },
          w: FLOW_BAND_W,
          h: app.h,
          offset: { x: Math.round(typeof flowX === "number" ? flowX : STATIC_FLOW_X), y: 0 },
          gradient: [withAlpha(lightHex, 0), withAlpha(lightHex, ha), withAlpha(lightHex, 0)],
          angle: 90, // 左→右横向渐变：透→亮→透
        })
      )
      return nodes
    }
    if (app.effect === "bands") {
      // F：按活跃数 1/2/3 条光带，高度/透明度/呼吸周期错峰；reduced 时保留分档、无动画
      const nodes = []
      for (let i = 0; i < app.layerCount && i < BAND_SHAPES.length; i++) {
        nodes.push(mk("glow-band-" + i, BAND_SHAPES[i].hMul, BAND_SHAPES[i].aMul, BAND_SHAPES[i].loop))
      }
      return nodes
    }
    // A：柔光呼吸（默认）
    return [mk("glow", 1, 1, LOOP_BREATH)]
  }


  function resetButton(disabled, onPress) {
    return ui.button({ key: "reset", text: t("common.reset"), variant: "ghost", size: "small", disabled: disabled, onPress: onPress })
  }

  // ---- 窗口底部光晕（覆盖层特效槽）----

  ctx.AddSlot({
    id: "glow",
    at: "window.overlay",
    render: function (view) {
      // 第一层 Memo：只在 redraw（store / 会话 / 主题 / reducedMotion）变化时重算会话计数与外观，
      // 避免流光的每帧位移都去 Sessions.List。
      return view.Memo("glow-layer", redraw.Version(), function () {
        const bright = readBrightness()
        if (bright === 0) {
          // 用户主动关闭光晕：任何状态（包括权限等待、取色预览）都不渲染，并取消挂起任务
          forceHide()
          stopFlow()
          return null
        }
        const counts = aggregateSessions(listSessions())
        const previewing = pickerOpen && typeof previewColor === "string" && previewColor.length > 0
        const alertOnly = readAlertOnly()
        // 可见性：权限 / 提问告警始终显示（alertOnly 不影响）；普通运行光晕在 alertOnly 时隐藏；取色预览始终可预览
        let targetVisible
        if (counts.alertCount > 0 || counts.questionCount > 0) targetVisible = true
        else if (previewing) targetVisible = true
        else targetVisible = counts.activeCount > 0 && !alertOnly
        const reduced = !!view.reducedMotion
        const app = computeAppearance(counts, previewing, bright, readSize(), view)
        if (targetVisible) lastShownAppearance = app
        updatePresence(targetVisible, reduced, app)
        if (presence === "hidden") {
          stopFlow()
          return null
        }
        // 淡出期间沿用淡出开始时的外观快照，避免颜色/层数跳变
        const renderApp = presence === "fading-out" && fadeSnapshot ? fadeSnapshot : app
        // 流光扫描脚本：仅在渲染 flow、非 reducedMotion 且任务可用时运行；其余情况一律取消
        if (renderApp.effect === "flow" && !reduced && taskAvailable()) startFlow(view)
        else stopFlow()
        // 第二层 Memo：只依赖独立的 flowSignal；每帧位移只重算这一层，复用上面算好的 renderApp
        const body = view.Memo("glow-flow", flowSignal.Version(), function () {
          const flowX = reduced ? STATIC_FLOW_X : flowOffset
          const nodes = glowLayerNodes(renderApp, reduced, glowAlpha, flowX)
          return nodes.length ? nodes : null
        })
        // 光晕层加可读 label（按状态）；与红色深浅/脉冲差异互为冗余，屏幕阅读器也能区分
        const statusKey = renderApp.mode === "alert" ? "glow.status.permission" : renderApp.mode === "question" ? "glow.status.question" : "glow.status.running"
        const statusLabel = t(statusKey)
        return ui.box({ w: "full", h: "full", key: "glow-layer", label: t("glow.status.label", { status: statusLabel }) }, body ? body : [])
      })
    },
  })

  // ---- 设置页 ----

  /** 预览卡：surface-1 背景、按主题补偿、实时反映颜色/亮度/大小/当前效果（reduced 时静态）。 */
  function previewCard(view, base, bright, sz, effect, reduced) {
    const bg = resolveThemeRgb("surface-1") || backgroundRgb(view)
    const comp = compensateColor(base, bg, CONTRAST_TARGET)
    const app = {
      mode: "normal",
      base: comp,
      effect: effect,
      layerCount: effect === "bands" ? 2 : 1,
      h: glowHeight(sz),
      bright: bright,
      alphaMul: 1,
      dark: isDark(view),
    }
    return ui.box(
      { key: "glow-preview", w: "full", h: 120, fill: "surface-1", border: "border-weak", radius: 8, clip: true },
      glowLayerNodes(app, reduced, 1, PREVIEW_FLOW_X)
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
        label: t("glow.color.current", { color: current }),
        onPress: view.Handler(function () {
          openPicker()
        }),
      }),
      ui.text(current, { key: "glow-swatch-hex", mono: true, size: 12, color: "text-weak" }),
      ui.button({
        key: "glow-pick",
        text: t("common.pickColor"),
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

  /** 亮度控件：contract 1.22 原生 ui.slider（numberValue / committed 事件），删除自绘滑块。 */
  function brightnessControl(view, value) {
    return ui.row({ key: "glow-brightness-controls", gap: 8, align: "center" }, [
      ui.slider({
        key: "glow-brightness-slider",
        w: SLIDER_W,
        value: value,
        min: 0,
        max: 100,
        step: 1,
        size: "small",
        help: t("glow.brightness.help"),
        onChange: view.Handler(function (e) {
          const n = e && typeof e.numberValue === "number" ? e.numberValue : NaN
          if (!isFinite(n)) return
          brightnessStore.Set(Math.round(clamp(n, 0, 100)))
        }),
      }),
      ui.text(value + "%", { key: "glow-brightness-value", tabular: true, size: 12, color: "text-weak", w: 40 }),
      resetButton(value === BRIGHTNESS_DEFAULT, view.Handler(function () {
        brightnessStore.Set(BRIGHTNESS_DEFAULT)
      })),
    ])
  }

  /** 大小控件：contract 1.22 原生 ui.slider（numberValue / committed 事件），删除自绘滑块。 */
  function sizeControl(view, value) {
    return ui.row({ key: "glow-size-controls", gap: 8, align: "center" }, [
      ui.slider({
        key: "glow-size-slider",
        w: SLIDER_W,
        value: value,
        min: SIZE_MIN,
        max: SIZE_MAX,
        step: 1,
        size: "small",
        help: t("glow.size.help"),
        onChange: view.Handler(function (e) {
          const n = e && typeof e.numberValue === "number" ? e.numberValue : NaN
          if (!isFinite(n)) return
          sizeStore.Set(Math.round(clamp(n, SIZE_MIN, SIZE_MAX)))
        }),
      }),
      ui.text(value + "%", { key: "glow-size-value", tabular: true, size: 12, color: "text-weak", w: 40 }),
      resetButton(value === SIZE_DEFAULT, view.Handler(function () {
        sizeStore.Set(SIZE_DEFAULT)
      })),
    ])
  }

  /** 动态效果行控件：ui.select（breath/flow/bands）+ 重置按钮。 */
  function effectControl(view, value) {
    return ui.row({ key: "glow-effect-controls", gap: 8, align: "center" }, [
      ui.select({
        key: "glow-effect-select",
        value: value,
        options: [
          { value: "breath", label: t("glow.effect.breath") },
          { value: "flow", label: t("glow.effect.flow") },
          { value: "bands", label: t("glow.effect.bands") },
        ],
        onChange: view.Handler(function (e) {
          const v = e && typeof e.value === "string" ? e.value : ""
          if (EFFECT_VALUES.indexOf(v) >= 0) effectStore.Set(v)
        }),
      }),
      resetButton(value === EFFECT_DEFAULT, view.Handler(function () {
        effectStore.Set(EFFECT_DEFAULT)
      })),
    ])
  }

  /** 仅告警模式行控件：ui.segmented（关闭 / 仅告警）+ 重置按钮。 */
  function alertOnlyControl(view, on) {
    return ui.row({ key: "glow-alertonly-controls", gap: 8, align: "center" }, [
      ui.segmented({
        key: "glow-alertonly-seg",
        value: on ? "1" : "0",
        items: [
          { id: "0", label: t("glow.alertOnly.off") },
          { id: "1", label: t("glow.alertOnly.on") },
        ],
        onChange: view.Handler(function (e) {
          const v = e && typeof e.value === "string" ? e.value : ""
          alertOnlyStore.Set(v === "1" ? 1 : 0)
        }),
      }),
      resetButton(!on, view.Handler(function () {
        alertOnlyStore.Set(0)
      })),
    ])
  }

  /** 语言行控件：ui.select（跟随 OpenCode / 简体中文 / English）+ 重置按钮。 */
  function languageControl(view, value) {
    return ui.row({ key: "glow-lang-controls", gap: 8, align: "center" }, [
      ui.select({
        key: "glow-lang-select",
        value: value,
        options: [
          { value: "auto", label: t("glow.lang.auto") },
          { value: "zh-CN", label: t("glow.lang.zh") },
          { value: "en", label: t("glow.lang.en") },
        ],
        onChange: view.Handler(function (e) {
          const v = e && typeof e.value === "string" ? e.value : ""
          if (LANG_VALUES.indexOf(v) >= 0) langStore.Set(v)
        }),
      }),
      resetButton(value === LANG_DEFAULT, view.Handler(function () {
        langStore.Set(LANG_DEFAULT)
      })),
    ])
  }

  // 设置页 / 取色弹窗注册句柄：语言切换时需要撤销旧注册再用新语言重新注册，
  // 否则宿主侧缓存的页面标题、导航标签与弹窗标题会停留在启动时的语言。
  let settingsPageHandle = null
  let dialogHandle = null

  /** 重新注册设置页与取色弹窗（先 Withdraw 旧句柄，再按当前语言注册）。 */
  function refreshRegistrations() {
    registerSettingsPage()
    registerDialog()
  }

  function registerSettingsPage() {
    if (settingsPageHandle && typeof settingsPageHandle.Withdraw === "function") {
      try {
        settingsPageHandle.Withdraw()
      } catch (e) {
        // 旧句柄已失效则忽略
      }
    }
    settingsPageHandle = ctx.AddSettingsPage({
      id: "working-glow",
      title: t("glow.title"),
      description: t("glow.description"),
      render: function (view) {
        return view.Memo("glow-settings", redraw.Version(), function () {
          const stored = readColor()
          const bright = readBrightness()
          const sz = readSize()
          const effect = readEffect()
          const base = previewBase(stored)
          return ui.col({ key: "glow-settings-root", gap: 16, w: "full", maxW: 720 }, [
            previewCard(view, base, bright, sz, effect, !!view.reducedMotion),
            ui.text(t("glow.preview.hint"), { key: "glow-preview-hint", size: 12, color: "text-weak" }),
            ui.settingsList({ key: "glow-settings-list", w: "full" }, [
              ui.settingsRow(
                { id: "glow-lang", title: t("glow.lang.title"), description: t("glow.lang.desc") },
                languageControl(view, readLang())
              ),
              ui.settingsRow(
                { id: "glow-color", title: t("glow.color.title"), description: t("glow.color.desc") },
                colorControl(view, stored)
              ),
              ui.settingsRow(
                { id: "glow-brightness", title: t("glow.brightness.title"), description: t("glow.brightness.desc") },
                brightnessControl(view, bright)
              ),
              ui.settingsRow(
                { id: "glow-size", title: t("glow.size.title"), description: t("glow.size.desc") },
                sizeControl(view, sz)
              ),
              ui.settingsRow(
                { id: "glow-effect", title: t("glow.effect.title"), description: t("glow.effect.desc") },
                effectControl(view, effect)
              ),
              ui.settingsRow(
                { id: "glow-alertonly", title: t("glow.alertOnly.title"), description: t("glow.alertOnly.desc") },
                alertOnlyControl(view, readAlertOnly())
              ),
            ]),
            ui.row({ key: "glow-reset-all-row", justify: "end", w: "full" }, [
              ui.button({
                key: "glow-reset-all",
                text: t("common.resetAll"),
                variant: "neutral",
                size: "small",
                onPress: view.Handler(resetAllSettings),
              }),
            ]),
          ])
        })
      },
    })
  }

  /** 全部重置：颜色 / 亮度 / 大小 / 效果 / 仅告警 / 语言 全部恢复默认，并轻量 Toast 提示。 */
  function resetAllSettings() {
    colorStore.Set(DEFAULT_COLOR)
    brightnessStore.Set(BRIGHTNESS_DEFAULT)
    sizeStore.Set(SIZE_DEFAULT)
    effectStore.Set(EFFECT_DEFAULT)
    alertOnlyStore.Set(0)
    langStore.Set(LANG_DEFAULT)
    toastInfo(t("glow.settings.resetDone"))
  }

  // ---- 自绘取色弹窗 ----

  function rgbField(label, editor) {
    return ui.col({ key: "picker-rgb-" + label, gap: 4 }, [
      ui.text(label, { key: "picker-rgb-label-" + label, size: 12, color: "text-weak" }),
      ui.field({ key: "picker-rgb-field-" + label, editor: editor, w: 94, label: t("glow.picker.fieldLabel", { label: label }) }),
    ])
  }

  function registerDialog() {
    if (dialogHandle && typeof dialogHandle.Withdraw === "function") {
      try {
        dialogHandle.Withdraw()
      } catch (e) {
        // 旧句柄已失效则忽略
      }
    }
    dialogHandle = ctx.AddDialog({
      id: "glow-color-picker",
      title: t("glow.picker.title"),
      render: function (view) {
        return view.Memo("glow-picker", redraw.Version(), function () {
          const hueHex = rgbToHex(hsvToRgb(draft.h, 1, 1))
          const currentHex = draftHex()
          // 取色圈 / 色相钮位置（中心对准，夹紧在区域内）
          const sx = clamp(Math.round(draft.s * SV_W) - PICKER_KNOB / 2, 0, SV_W - PICKER_KNOB)
          const sy = clamp(Math.round((1 - draft.v) * SV_H) - PICKER_KNOB / 2, 0, SV_H - PICKER_KNOB)
          const hy = clamp(Math.round((draft.h / 360) * HUE_H) - 2, 0, HUE_H - 4)

          // 1) 2D 饱和度/明度取色区：底色为当前色相纯色，叠白→透明（横向）与透明→黑（纵向）
          const svArea = ui.box(
            {
              key: "picker-sv",
              w: SV_W,
              h: SV_H,
              fill: ui.hex(hueHex),
              radius: 6,
              clip: true,
              cursor: "crosshair",
              focusable: true,
              label: t("glow.picker.sv"),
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

          // 2) 右侧竖向色相条：上红 → 黄 → 绿 → 青 → 蓝 → 品红 → 下红
          const hueBar = ui.box(
            {
              key: "picker-hue",
              w: HUE_W,
              h: HUE_H,
              radius: 6,
              clip: true,
              cursor: "pointer",
              focusable: true,
              label: t("glow.picker.hue"),
              gradient: HUE_STOPS.map(function (c) {
                return ui.hex(c)
              }),
              angle: 180,
              onDrag: view.Handler(function (e) {
                if (typeof e.fy !== "number" || !isFinite(e.fy)) return
                applyDraftHsv(clamp01(e.fy) * 360, draft.s, draft.v)
              }),
            },
            [
              ui.box({
                key: "picker-hue-dot",
                pin: { left: 0, right: 0, top: hy },
                h: 4,
                radius: 2,
                fill: ui.hex("#FFFFFFFF"),
                border: ui.hex("#00000080"),
                borderWidth: 1,
              }),
            ]
          )

          // 3) 左侧预设色板（3 列 × 5 行）+ 屏幕吸管按钮
          const swatchNodes = []
          for (let i = 0; i < PALETTE.length; i++) {
            const swHex = PALETTE[i]
            const swRgb = parseHex(swHex)
            swatchNodes.push(
              ui.box({
                key: "picker-swatch-" + i,
                w: PALETTE_SWATCH,
                h: PALETTE_SWATCH,
                radius: 3,
                fill: ui.hex(swHex),
                border: currentHex === swHex ? "text-strong" : "border-weak",
                borderWidth: currentHex === swHex ? 2 : 1,
                cursor: "pointer",
                focusable: true,
                label: t("glow.picker.swatchLabel", { color: swHex }),
                onPress: view.Handler(function () {
                  if (swRgb) applyDraftRgb(swRgb, null)
                }),
              })
            )
          }
          const paletteRows = []
          const rowCount = Math.ceil(PALETTE.length / PALETTE_COLS)
          for (let r = 0; r < rowCount; r++) {
            const cells = []
            for (let c = 0; c < PALETTE_COLS; c++) {
              const idx = r * PALETTE_COLS + c
              if (idx < swatchNodes.length) cells.push(swatchNodes[idx])
            }
            paletteRows.push(ui.row({ key: "picker-palette-row-" + r, gap: PALETTE_GAP }, cells))
          }
          const palette = ui.col({ key: "picker-palette", gap: PALETTE_GAP, w: PALETTE_W }, [
            ui.col({ key: "picker-palette-grid", gap: PALETTE_GAP, label: t("glow.picker.palette") }, paletteRows),
            ui.button({
              key: "picker-eyedropper",
              text: t("glow.picker.eyedropper"),
              variant: eyedropperArmed ? "primary" : "neutral",
              size: "small",
              onPress: view.Handler(function () {
                startEyedropper()
              }),
            }),
          ])

          const mainRow = ui.row({ key: "picker-main", gap: 12, align: "start" }, [palette, svArea, hueBar])

          // 4) 颜色输入区：HEX 框 + 红/绿/蓝数字框
          const inputs = ui.col({ key: "picker-inputs", gap: 10, w: PICKER_CONTENT_W }, [
            ui.row({ key: "picker-hex-row", gap: 8, align: "center" }, [
              ui.text(t("glow.picker.rgb"), { key: "picker-model-label", size: 12, color: "text-weak", w: 34 }),
              ui.field({ key: "picker-hex-field", editor: hexEditor, placeholder: "#RRGGBB", mono: true, w: 160, label: t("glow.picker.hex") }),
            ]),
            ui.row({ key: "picker-rgb-row", gap: 8 }, [
              rgbField(t("glow.picker.red"), redEditor),
              rgbField(t("glow.picker.green"), greenEditor),
              rgbField(t("glow.picker.blue"), blueEditor),
            ]),
          ])

          // 5) 键盘可操作备选：色相 / 饱和度原生滑块（方向键可步进），与取色区 / 色相条保持同步
          const sliderHalf = Math.floor((PICKER_CONTENT_W - 12) / 2)
          const a11ySliders = ui.row({ key: "picker-sliders", gap: 12, w: PICKER_CONTENT_W, align: "center" }, [
            ui.slider({
              key: "picker-hue-slider",
              w: sliderHalf,
              value: Math.round(draft.h),
              min: 0,
              max: 360,
              step: 1,
              size: "small",
              help: t("glow.picker.hueHelp"),
              onChange: view.Handler(function (e) {
                const n = e && typeof e.numberValue === "number" ? e.numberValue : NaN
                if (!isFinite(n)) return
                applyDraftHsv(n, draft.s, draft.v)
              }),
            }),
            ui.slider({
              key: "picker-sat-slider",
              w: sliderHalf,
              value: Math.round(draft.s * 100),
              min: 0,
              max: 100,
              step: 1,
              size: "small",
              help: t("glow.picker.satHelp"),
              onChange: view.Handler(function (e) {
                const n = e && typeof e.numberValue === "number" ? e.numberValue : NaN
                if (!isFinite(n)) return
                applyDraftHsv(draft.h, n / 100, draft.v)
              }),
            }),
          ])

          // 6) 底部按钮行（靠右）：确定 / 取消，与经典取色器一致
          const actions = ui.row({ key: "picker-actions", gap: 8, justify: "end", w: PICKER_CONTENT_W }, [
            ui.button({
              key: "picker-done",
              text: t("common.done"),
              variant: "primary",
              onPress: view.Handler(function () {
                closePicker(true)
              }),
            }),
            ui.button({
              key: "picker-cancel",
              text: t("common.cancel"),
              variant: "neutral",
              onPress: view.Handler(function () {
                closePicker(false)
              }),
            }),
          ])

          return ui.frame(
            { key: "picker-root", direction: "col", gap: 12, pad: 20, w: PICKER_CONTENT_W + 40, focusReturn: "glow-pick" },
            [mainRow, inputs, a11ySliders, actions]
          )
        })
      },
      onDismiss: function () {
        closePicker(false) // Esc / 点击外部：不写 store；closePicker 自身幂等
      },
    })
  }

  // 首次注册（语言切换时由 refreshRegistrations 重新注册）
  registerSettingsPage()
  registerDialog()

  // ---- 卸载/重载/禁用/关窗清理：取消全部挂起的宿主任务，保证零残留 ----
  connect(ctx.Disposing, function () {
    forceHide() // 取消淡入淡出任务
    stopFlow() // 取消流光扫描任务
    cancelPendingOpen() // 取消尚未触发的取色弹窗打开
    cancelEyedropper() // 结束可能仍在等待点击的吸管进程
  })
})
// 仅供 tests/ 使用的内部纯函数 / 常量导出（宿主加载时会忽略该附加属性）。
module.exports.__test = {
  DEFAULT_COLOR: DEFAULT_COLOR,
  clamp: clamp,
  clamp01: clamp01,
  byte: byte,
  rgbToHex: rgbToHex,
  parseHex: parseHex,
  parseHexLoose: parseHexLoose,
  normalizeColor: normalizeColor,
  rgbToHsv: rgbToHsv,
  hsvToRgb: hsvToRgb,
  mixWhite: mixWhite,
  relativeLuminance: relativeLuminance,
  contrastRatio: contrastRatio,
  readNumberClamped: readNumberClamped,
  validateLoop: validateLoop,
  aggregateSessions: aggregateSessions,
  MESSAGES: MESSAGES,
  interpolate: interpolate,
  LOOPS: {
    breath: LOOP_BREATH,
    flowBase: LOOP_FLOW_BASE,
    alert: LOOP_ALERT,
    bands: BAND_SHAPES.map(function (b) {
      return b.loop
    }),
  },
}