import { CURSOR_TOKEN_CSS } from "@browserkit/engine/cursor-mark";

// The orb's own layer: the hit target and the one box's frame. Never a page dim or blur: only the
// box itself is glass. The glyph itself is the shared page cursor, so this layer does not draw a
// second one. Colours come from the cursor token group, which does not follow the page theme.
const LAYER_STYLE = `
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
.hit {
  all: unset; position: fixed; left: 0; top: 0; width: 32px; height: 32px;
  border-radius: var(--graft-r-full); pointer-events: auto; cursor: default; will-change: transform;
}
/* While a run drives the page or the box is open, the hit target is gone: no stray pointer. */
:host([data-run]) .hit, :host([data-open]) .hit { display: none; }
/* The engine's hand-off card is the one surface while it asks: the box fades out beside it. */
:host([data-handoff]) iframe { opacity: 0 !important; visibility: hidden; pointer-events: none !important; transition: opacity 160ms ease, visibility 0s 160ms; }
.hit:focus-visible { outline: 2px solid var(--graft-island-focus); outline-offset: -4px; }
/* The one box. Compose, the working bar, the hand-off ask and the live transcript are all this
   frame: it morphs its size and place on one deceleration curve, never swapping surfaces. */
iframe {
  position: fixed; left: 0; top: 0; border: 0; background: transparent;
  pointer-events: auto; color-scheme: light dark; opacity: 0;
  transform: scale(.96); transform-origin: 0 0;
  transition: opacity .22s ease, transform .38s cubic-bezier(.16, 1, .3, 1),
    width .38s cubic-bezier(.16, 1, .3, 1), height .38s cubic-bezier(.16, 1, .3, 1),
    left .38s cubic-bezier(.16, 1, .3, 1), top .38s cubic-bezier(.16, 1, .3, 1);
}
iframe.on { opacity: 1; transform: none; }
iframe.off {
  visibility: hidden;
  transition: opacity .2s ease, transform .2s ease, visibility 0s linear .2s;
}
/* Folded, the bar rides beside the moving cursor: follow it quickly, without lag. */
:host([data-folded]:not([data-open])) iframe.on { transition-duration: .22s, .38s, .38s, .38s, .14s, .14s; }
@media (prefers-reduced-motion: reduce) {
  iframe { transition: none; }
}
:host([data-reduced-motion]) iframe { transition: none; }
`;

export const OVERLAY_STYLE = ":host { all: initial; }" + CURSOR_TOKEN_CSS + LAYER_STYLE;
