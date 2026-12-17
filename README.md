# opencode-working-glow（思考光晕）

OpenCode Desktop 的 GUI 插件：会话运行时在窗口底部显示自下而上的光晕；同一会话有权限请求等待时光晕变红。可在 OpenCode 设置页调整颜色、亮度与大小。

从 v1.1.0 起采用 OpenCode Desktop 2.6.0+ 的**新 GUI 插件格式**（契约 1.21）：插件根目录放 `plugin.toml`（清单）+ `init.js`（CommonJS 入口，`module.exports = plugin.defineWindow(...)`），UI 全部用 `ui.*` 声明式节点构建，无 DOM/CSS 注入。

- 当前会话运行（`busy` / `waiting-permission`）时，窗口底部显示自下而上的渐变光晕（覆盖层特效槽 `window.overlay`）。
- 权限请求等待（`waiting-permission`）时光晕**固定显示红色 `#FF3B30`**，不跟随自定义颜色。
- 会话空闲时不显示。
- 设置页「思考光晕」：光晕颜色（自绘取色弹窗）、亮度滑块、大小滑块，附实时预览区。
- 零依赖、零特权能力（`plugin.toml` 不申请任何 `capabilities`）；无定时器、无网络、无进程。

## 要求

- OpenCode Desktop **2.6.0 或更高**（支持 `plugin.toml` + `init.js` 契约 1.21 新格式的版本）。
- 桌面端自带 server（GUI 插件连接远程 server 时不加载）。

## 安装

在 OpenCode 配置（Windows：`C:/Users/<你>/.config/opencode/opencode.json`）的 `plugins` 数组加入插件目录的**绝对路径**（指向 `plugin` 文件夹，用正斜杠）：

```json
{
  "plugins": [
    "D:/Opencode/Workshop/交付产品/opencode-思考光晕/plugin"
  ]
}
```

重启 OpenCode Desktop。宿主读取根目录 `plugin.toml` 并加载 `init.js`。

> 注意：`package.json` 中**不能添加 `exports` 字段**——本地目录形式的插件只有在无 `exports` 时，宿主才会去读根目录的 `plugin.toml`。

## 配置键与默认值

所有设置保存在插件的三个全局 store 中（宿主自动持久化到 SQLite，重启/重载后保持）：

| store | 类型 | 默认值 | 范围 | 说明 |
|---|---|---|---|---|
| `color` | string | `"#FF8A00"` | 规范化为 `#RRGGBB` 大写 | 光晕颜色；非法输入自动回退默认色 |
| `brightness` | number | `100` | 0–100（百分比） | 亮度；读取时四舍五入并夹紧 |
| `size` | number | `100` | 50–150（百分比） | 大小；`size=100` 时光晕高 140 逻辑像素（50%→70，150%→210） |

- 亮度映射：浅色基线透明度 22% / 14% / 5% / 0，深色 20% / 12% / 4% / 0（从底到顶），各乘以 `brightness/100` 后转 `#RRGGBBAA`。`brightness=100` 与旧版观感一致。
- 修改均通过 `Store.Value(...).Set(...)` 写入，无需手动保存。

## 用法

1. **打开设置页**：设置 → 「思考光晕」（或直接在设置搜索里搜“光晕 / 颜色 / 亮度 / 大小”）。
2. **颜色**：点击色块或「选择颜色…」打开取色弹窗（仿 Windows 取色器：2D 饱和度/明度取色区、色相条、HEX 与红/绿/蓝输入框）。弹窗内任何拖动/输入都会实时预览（包括窗口底部临时光晕），点「完成」才保存；「取消」或按 Esc 放弃。
3. **亮度 / 大小**：拖动滑块即时保存；「重置」按钮恢复默认值。
4. 会话开始运行后，窗口底部出现光晕；出现权限请求时光晕变红。

## 验证

- CLI：`opencode-cli.exe api plugin.list` 应列出 `opencode-working-glow`，返回 `"features":{"gui":true}`（不再是空）。
- 设置 → 「思考光晕」页面能打开，预览区与三个控件可用。
- 让当前会话跑一轮任务：窗口底部出现光晕；触发一次权限请求：光晕变红。
- 修改任意设置后重启桌面端：设置保持（SQLite 持久化）。

## 文件

| 文件 | 用途 |
|---|---|
| `plugin.toml` | 新格式插件清单（contract 1.21）：id、3 个全局 store 声明，无 capabilities |
| `init.js` | 新格式入口（纯 CommonJS）：光晕 slot、设置页、取色弹窗、颜色算法 |
| `gui-experimental.cjs` | 旧格式 bundle（2.5.x 及以前加载），2.6.0+ 不再加载，仅作历史保留 |
| `src/gui.ts`、`src/glow-css.ts` | 旧版源码（TypeScript + DOM/Solid），仅作行为参考，已不再构建使用 |
| `package.json` | 包名与版本（1.1.0）；刻意不设 `exports`，见上文安装注意 |

## 与旧版本（1.0.0）的关系

- 旧版使用 `@opencode/plugin/gui` + `gui-experimental.cjs`（Solid/DOM 注入），OpenCode Desktop 2.6.0 已不再加载该格式（`opencode plugin list` 中 features 为空）。
- 新版在 `window.overlay` 覆盖层用 `ui.box` + `gradient` 重建光晕：亮度基线与旧版相同（浅色 22/14/5/0、深色 20/12/4/0）；高度改为固定 140px × 大小百分比（旧版为跟随模型控件高度，回退 56px，新版不依赖 DOM 锚点）。
- 旧版 `prefers-reduced-motion` 呼吸动画在新格式下省略（静态渐变），未使用任何脚本定时器。

## 已知限制

- GUI 插件只在桌面端本地 server 加载；连接远程 server 时不加载。
- 取色弹窗打开时会话未运行也能看到光晕预览，这是预期行为（方便调色）；关闭弹窗后恢复。
- 若未来宿主移除 `window.overlay` 槽位，光晕将不显示（本插件不改 DOM、不降级注入）。
- 契约 1.21 为当前版本；若宿主升级后契约不兼容，需按官方类型声明重新适配 `init.js`。

## License

MIT。OpenCode 本身由其作者以 MIT 发布；本仓库是独立插件，除公开插件 API 外不含上游源码。
