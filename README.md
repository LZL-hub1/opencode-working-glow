# opencode-working-glow

A GUI-only plugin for [OpenCode](https://opencode.ai) Desktop: a bottom glow while the current session is running, turning red while a permission request is waiting.

- Orange glow (`#FF8A00`) while the routed session is `running`.
- The same element turns red (`#FF3B30`) while that session has pending permission requests.
- Minimal footprint: one fixed, `pointer-events: none` element; no animation timers, no `requestAnimationFrame`, no extra dependencies.
- Respects `prefers-reduced-motion` and the app's `data-motion="reduce"`.
- At least 300 ms of visible glow, so very short runs are still noticeable.

## Requirements

- OpenCode Desktop 2.5.1 or a build that supports the experimental GUI plugin API (`@opencode/plugin/gui`).
- The desktop app's own server. GUI plugins are not loaded when connected to a remote server.

This is an unofficial add-on. It is not affiliated with the OpenCode project. The GUI plugin API is experimental and may change between releases.

## Install

Clone the repository somewhere permanent:

```bash
git clone https://github.com/YOUR_NAME/opencode-working-glow.git
```

Add the **absolute path of the cloned directory** to the `plugins` array in your OpenCode config (`~/.config/opencode/opencode.json`, on Windows `C:/Users/<you>/.config/opencode/opencode.json`). Use forward slashes and point to the folder, not to the `.cjs` file:

```json
{
  "plugins": [
    "/absolute/path/to/opencode-working-glow"
  ]
}
```

Restart OpenCode Desktop. On startup the host resolves `gui-experimental.cjs` from the plugin directory. No build step is needed for normal use, because the bundle is committed.

The plugin is not published to npm. Distributing the source and loading it from a local path is intentional for now.

## Build

The source is plain TypeScript using native DOM APIs and `solid-js` reactivity, so it does not need a JSX/Solid compiler. The host provides `solid-js` and `@opencode/plugin/gui`; both must stay external:

```bash
bun run build
```

Equivalent to:

```bash
bun build ./src/gui.ts \
  --outfile ./gui-experimental.cjs \
  --format cjs --target node \
  --external solid-js --external @opencode/plugin/gui
```

The bundle is about 8 KB.

## How it works

- Registers a `Slot` contribution for `window.bottom` and appends the element to `document.body`, avoiding the composer container's transform so `position: fixed` works.
- Reads `ctx.sessions.current()`, `server.data.session.status(id)` and `server.data.session.permission.list(id)` reactively.
- Measures the composer's stock model control (`[data-action="composer-model"]`) to align the top edge of the glow. If that attribute disappears in a future release, the glow falls back to a 56 px height.
- Injects its CSS through the `Style` registry.
- If an older asar-patched glow element (without `data-working-glow-plugin`) is already present, the plugin skips rendering to avoid stacking two glows.

## Files

| File | Purpose |
|---|---|
| `gui-experimental.cjs` | CommonJS bundle loaded by the host |
| `src/gui.ts` | Plugin definition, state machine, DOM and measurement |
| `src/glow-css.ts` | CSS registered through `Style` |
| `package.json` | Package name (`opencode-working-glow`, used as the plugin id) and build script |

## Known limitations

- The anchor is the stock `[data-action="composer-model"]` attribute. If upstream changes it, the glow still appears but its top edge falls back to 56 px.
- The element is measured on state changes and window resizes; expanding an attachment inside the composer does not immediately move it.
- GUI plugins load only in the desktop app's local server, not when connected to a remote server.

## License

MIT. OpenCode itself is MIT-licensed by its authors; this repository is an independent plugin and includes no upstream source code beyond the public plugin API surface.
