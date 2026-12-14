import { Plugin, Slot, Style } from "@opencode/plugin/gui"
import { createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { css } from "./glow-css"

/*
 * The bottom glow as a GUI-only OpenCode plugin.
 *
 * It renders the same element the app patch drew, but from outside the app so an official update cannot
 * overwrite it. Two reactive reads drive it, both already synced by the app:
 *   - `session.status(id) === "running"` -> glow on
 *   - `session.permission.list(id)` non-empty -> same element turns red
 *
 * The top edge is the model control's top edge, read from the stock `[data-action="composer-model"]`
 * button (no patched attribute), so the glow never reaches into that control.
 */

// The composer's model control in every variant (dialog chip, drawer chip, preset chip): 44px toolbar + 12px padding.
const ANCHOR_SELECTOR = '[data-action="composer-model"]'
const FALLBACK_HEIGHT = 56

/** How long the glow stays after work stops, so a turn shorter than a blink still shows it. */
const MINIMUM_MS = 300

type GlowState =
  | { readonly status: "hidden"; readonly attempt: number }
  | { readonly status: "visible"; readonly attempt: number; readonly shownAt: number }
  | { readonly status: "lingering"; readonly attempt: number; readonly shownAt: number; readonly delayMs: number }

function initial(working: boolean, now: number): GlowState {
  return working ? { status: "visible", attempt: 0, shownAt: now } : { status: "hidden", attempt: 0 }
}

function sync(state: GlowState, working: boolean, now: number, minimum: number): GlowState {
  if (working) {
    if (state.status === "visible") return state

    // A new attempt invalidates the timer of the hide this start interrupted.
    return { status: "visible", attempt: state.attempt + 1, shownAt: now }
  }

  if (state.status === "hidden" || state.status === "lingering") return state

  const remaining = minimum - (now - state.shownAt)

  if (remaining > 0)
    return { status: "lingering", attempt: state.attempt + 1, shownAt: state.shownAt, delayMs: remaining }

  return { status: "hidden", attempt: state.attempt + 1 }
}

function elapsed(state: GlowState, attempt: number): GlowState {
  if (state.status !== "lingering" || attempt !== state.attempt) return state

  return { status: "hidden", attempt: state.attempt }
}

function visible(state: GlowState) {
  return state.status !== "hidden"
}

function delay(state: GlowState) {
  return state.status === "lingering" ? state.delayMs : undefined
}

type VisibilityAware = HTMLElement & { checkVisibility?: (options?: Record<string, boolean>) => boolean }

/** The visible model control nearest the bottom of the window, or nothing when none is on screen. */
function findAnchor() {
  let best: HTMLElement | undefined
  let bestTop = -Infinity

  for (const node of document.querySelectorAll<VisibilityAware>(ANCHOR_SELECTOR)) {
    const rect = node.getBoundingClientRect()

    if (!node.isConnected || rect.width === 0 || rect.height === 0) continue
    if (rect.top >= window.innerHeight || rect.bottom <= 0) continue

    if (typeof node.checkVisibility === "function" && !node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }))
      continue

    if (rect.top > bestTop) {
      best = node
      bestTop = rect.top
    }
  }

  return best
}

export default Plugin.define({
  setup(ctx) {
    ctx.add(Style, css)

    ctx.add(Slot, {
      at: "window.bottom",
      render() {
        // A build that still carries the app patch draws the same element itself; adding a second one would
        // double its opacity. Step aside until that build is replaced by an official update.
        if (document.querySelector('[data-component="working-glow"]:not([data-working-glow-plugin])')) return null

        // Portalled to the body by hand: the composer's spring writes transforms, which would become the
        // containing block of a fixed child and drag the glow around.
        const glow = document.createElement("div")
        glow.setAttribute("data-component", "working-glow")
        glow.setAttribute("data-working-glow-plugin", "true")
        glow.setAttribute("data-visible", "false")
        glow.setAttribute("data-alert", "false")
        glow.setAttribute("aria-hidden", "true")
        document.body.appendChild(glow)
        onCleanup(() => glow.remove())

        const [state, setState] = createSignal<GlowState>(initial(false, Date.now()))
        const [alert, setAlert] = createSignal(false)
        let timer: ReturnType<typeof setTimeout> | undefined

        const session = () => ctx.sessions.current()

        const working = () => {
          const current = session()
          return current ? current.server.data.session.status(current.id) === "running" : false
        }

        const pending = () => {
          const current = session()
          return current ? (current.server.data.session.permission.list(current.id)?.length ?? 0) > 0 : false
        }

        const measure = () => {
          const anchor = findAnchor()
          const height = anchor
            ? Math.max(0, Math.floor(window.innerHeight - anchor.getBoundingClientRect().top))
            : FALLBACK_HEIGHT
          glow.style.setProperty("--working-glow-height", `${height}px`)
        }

        // One effect for status and geometry: when it runs, the composer has already reacted to the same change.
        createEffect(() => {
          const now = Date.now()
          const next = sync(state(), working(), now, MINIMUM_MS)

          if (next !== state()) setState(next)
          measure()
        })

        createEffect(() => {
          const current = state()
          const wait = delay(current)
          const attempt = current.attempt

          clearTimeout(timer)
          if (wait === undefined) return

          timer = setTimeout(
            () => setState((previous) => elapsed(previous, attempt)),
            Math.ceil(wait),
          )
        })

        createEffect(() => glow.setAttribute("data-visible", visible(state()) ? "true" : "false"))
        createEffect(() => setAlert(pending()))
        createEffect(() => glow.setAttribute("data-alert", alert() ? "true" : "false"))

        onMount(() => {
          // The composer can render the model control a frame after the glow mounts, so measure again when it settles.
          const frame = requestAnimationFrame(measure)
          const update = () => measure()

          window.addEventListener("resize", update)
          window.visualViewport?.addEventListener("resize", update)
          onCleanup(() => {
            cancelAnimationFrame(frame)
            window.removeEventListener("resize", update)
            window.visualViewport?.removeEventListener("resize", update)
            clearTimeout(timer)
          })
        })

        return null
      },
    })
  },
})
