var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

/* 交付产品/opencode-思考光晕/plugin/src/gui.ts */
var exports_gui = {};
__export(exports_gui, {
  default: () => gui_default
});
module.exports = __toCommonJS(exports_gui);
var import_gui = require("@opencode/plugin/gui");
var import_solid_js = require("solid-js");

/* 交付产品/opencode-思考光晕/plugin/src/glow-css.ts */
var css = String.raw`
[data-component="working-glow"] {
  position: fixed;
  inset-inline: 0;
  bottom: 0;
  z-index: 20;
  height: var(--working-glow-height, 56px);
  pointer-events: none;
  opacity: 0;
  transition: opacity 200ms ease-out;
  --working-glow-stop-1: 22%;
  --working-glow-stop-2: 14%;
  --working-glow-stop-3: 5%;
  --working-glow-r: 255;
  --working-glow-g: 138;
  --working-glow-b: 0;
}

[data-component="working-glow"][data-visible="true"] {
  opacity: 1;
}

[data-component="working-glow"][data-alert="true"] {
  --working-glow-r: 255;
  --working-glow-g: 59;
  --working-glow-b: 48;
}

[data-component="working-glow"]::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image: linear-gradient(
    to top,
    rgba(var(--working-glow-r), var(--working-glow-g), var(--working-glow-b), var(--working-glow-stop-1)) 0%,
    rgba(var(--working-glow-r), var(--working-glow-g), var(--working-glow-b), var(--working-glow-stop-2)) 38%,
    rgba(var(--working-glow-r), var(--working-glow-g), var(--working-glow-b), var(--working-glow-stop-3)) 72%,
    transparent 100%
  );
  animation: working-glow-surge var(--working-glow-period, 4000ms) ease-in-out infinite;
  will-change: transform, opacity;
}

@keyframes working-glow-surge {
  0%,
  100% {
    transform: translateY(0);
    opacity: var(--working-glow-min-opacity, 0.5);
  }

  50% {
    transform: translateY(calc(var(--working-glow-height, 56px) * var(--working-glow-amplitude, -0.12)));
    opacity: var(--working-glow-max-opacity, 1);
  }
}

[data-color-scheme="dark"] [data-component="working-glow"] {
  --working-glow-stop-1: 20%;
  --working-glow-stop-2: 12%;
  --working-glow-stop-3: 4%;
}

:root[data-motion="reduce"] [data-component="working-glow"] {
  transition-duration: 100ms;
}

:root[data-motion="reduce"] [data-component="working-glow"]::before {
  animation: none;
}

@media (prefers-reduced-motion: reduce) {
  [data-component="working-glow"] {
    transition-duration: 100ms;
  }

  [data-component="working-glow"]::before {
    animation: none;
  }
}
`;

/* 交付产品/opencode-思考光晕/plugin/src/gui.ts */
var ANCHOR_SELECTOR = '[data-action="composer-model"]';
var FALLBACK_HEIGHT = 56;
var MINIMUM_MS = 300;
function initial(working, now) {
  return working ? { status: "visible", attempt: 0, shownAt: now } : { status: "hidden", attempt: 0 };
}
function sync(state, working, now, minimum) {
  if (working) {
    if (state.status === "visible")
      return state;
    return { status: "visible", attempt: state.attempt + 1, shownAt: now };
  }
  if (state.status === "hidden" || state.status === "lingering")
    return state;
  const remaining = minimum - (now - state.shownAt);
  if (remaining > 0)
    return { status: "lingering", attempt: state.attempt + 1, shownAt: state.shownAt, delayMs: remaining };
  return { status: "hidden", attempt: state.attempt + 1 };
}
function elapsed(state, attempt) {
  if (state.status !== "lingering" || attempt !== state.attempt)
    return state;
  return { status: "hidden", attempt: state.attempt };
}
function visible(state) {
  return state.status !== "hidden";
}
function delay(state) {
  return state.status === "lingering" ? state.delayMs : undefined;
}
function findAnchor() {
  let best;
  let bestTop = -Infinity;
  for (const node of document.querySelectorAll(ANCHOR_SELECTOR)) {
    const rect = node.getBoundingClientRect();
    if (!node.isConnected || rect.width === 0 || rect.height === 0)
      continue;
    if (rect.top >= window.innerHeight || rect.bottom <= 0)
      continue;
    if (typeof node.checkVisibility === "function" && !node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }))
      continue;
    if (rect.top > bestTop) {
      best = node;
      bestTop = rect.top;
    }
  }
  return best;
}
var gui_default = import_gui.Plugin.define({
  setup(ctx) {
    ctx.add(import_gui.Style, css);
    ctx.add(import_gui.Slot, {
      at: "window.bottom",
      render() {
        if (document.querySelector('[data-component="working-glow"]:not([data-working-glow-plugin])'))
          return null;
        const glow = document.createElement("div");
        glow.setAttribute("data-component", "working-glow");
        glow.setAttribute("data-working-glow-plugin", "true");
        glow.setAttribute("data-visible", "false");
        glow.setAttribute("data-alert", "false");
        glow.setAttribute("aria-hidden", "true");
        document.body.appendChild(glow);
        import_solid_js.onCleanup(() => glow.remove());
        const [state, setState] = import_solid_js.createSignal(initial(false, Date.now()));
        const [alert, setAlert] = import_solid_js.createSignal(false);
        let timer;
        const session = () => ctx.sessions.current();
        const working = () => {
          const current = session();
          return current ? current.server.data.session.status(current.id) === "running" : false;
        };
        const pending = () => {
          const current = session();
          return current ? (current.server.data.session.permission.list(current.id)?.length ?? 0) > 0 : false;
        };
        const measure = () => {
          const anchor = findAnchor();
          const height = anchor ? Math.max(0, Math.floor(window.innerHeight - anchor.getBoundingClientRect().top)) : FALLBACK_HEIGHT;
          glow.style.setProperty("--working-glow-height", `${height}px`);
        };
        import_solid_js.createEffect(() => {
          const now = Date.now();
          const next = sync(state(), working(), now, MINIMUM_MS);
          if (next !== state())
            setState(next);
          measure();
        });
        import_solid_js.createEffect(() => {
          const current = state();
          const wait = delay(current);
          const attempt = current.attempt;
          clearTimeout(timer);
          if (wait === undefined)
            return;
          timer = setTimeout(() => setState((previous) => elapsed(previous, attempt)), Math.ceil(wait));
        });
        import_solid_js.createEffect(() => glow.setAttribute("data-visible", visible(state()) ? "true" : "false"));
        import_solid_js.createEffect(() => setAlert(pending()));
        import_solid_js.createEffect(() => glow.setAttribute("data-alert", alert() ? "true" : "false"));
        import_solid_js.onMount(() => {
          const frame = requestAnimationFrame(measure);
          const update = () => measure();
          window.addEventListener("resize", update);
          window.visualViewport?.addEventListener("resize", update);
          import_solid_js.onCleanup(() => {
            cancelAnimationFrame(frame);
            window.removeEventListener("resize", update);
            window.visualViewport?.removeEventListener("resize", update);
            clearTimeout(timer);
          });
        });
        return null;
      }
    });
  }
});
