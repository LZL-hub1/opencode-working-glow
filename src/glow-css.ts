/*
 * The running Session's bottom glow (surge variant, no @property / no color-mix).
 * Same visuals as the original app patch: it ends at the model control's top edge (measured in gui.ts),
 * stays behind the composer (which sits at z-70) and never takes pointer input. The surge animation lives
 * on the ::before pseudo-element so the enter/leave fade on the host keeps working, and both animate only
 * compositor properties (transform / opacity): no layout, no repaint, no JS timers.
 *
 * Kept as a TypeScript string so the plugin needs no CSS loader; `ctx.add(Style, css)` injects it.
 */
export const css = String.raw`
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
`
