import { CURSOR_TOKEN_CSS } from "@browserkit/engine/cursor-mark";

// The orb's own layer: the hit target, the pill and the ask box frame. Never a page dim or blur:
// only the box itself is glass. The glyph itself is the
// shared page cursor, so this layer does not draw a second one. Island colours come from the
// cursor token group, which does not follow the page theme.
const LAYER_STYLE = `
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
.hit {
  all: unset; position: fixed; left: 0; top: 0; width: 32px; height: 32px;
  border-radius: var(--graft-r-full); pointer-events: auto; cursor: default; will-change: transform;
}
/* While a run drives the page or the box is open, the hit target is gone: no stray pointer. */
:host([data-run]) .hit, :host([data-open]) .hit { display: none; }
/* The engine's hand-off card is the one surface while it asks: the open box fades out beside it. */
:host([data-handoff]) iframe { opacity: 0 !important; visibility: hidden; pointer-events: none !important; transition: opacity 160ms ease, visibility 0s 160ms; }
.hit:focus-visible { outline: 2px solid var(--graft-island-focus); outline-offset: -4px; }
/* The pill hugs its words ("Working · 3s"): no dead space, ellipsis only past 360px. */
.pill {
  position: fixed; left: 0; top: 0; display: flex; align-items: center; gap: 8px;
  width: max-content; min-width: 0; max-width: 360px; padding: 5px 5px 5px 12px; box-sizing: border-box;
  border-radius: 18px; pointer-events: none; white-space: nowrap;
  will-change: transform;
  transition: transform .28s ease, opacity .3s ease, scale .28s ease, width .32s cubic-bezier(.2, .8, .2, 1),
    height .32s cubic-bezier(.2, .8, .2, 1), border-radius .32s ease, padding .32s ease, background-color .32s ease;
  font: 500 var(--graft-fs-md)/17px -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", sans-serif;
  color: var(--graft-island-ink); background: var(--graft-island-bg);
  -webkit-backdrop-filter: none; backdrop-filter: none;
  box-shadow: var(--graft-island-elev);
}
.pill .label, .pill .ic { pointer-events: auto; }
.pill[hidden] { display: none; }
.pill.fading { opacity: 0; }
.pill.enter { opacity: 0; scale: .92; }
/* The same island, asking: the hand-off's request in bone, the answer field, I'm done in ochre
   and a quiet Skip. The pill's own controls step out; the frame grows around the ask. */
.pill .ask { display: none; }
.pill.asking {
  flex-direction: column; align-items: stretch; gap: 0; width: 320px; max-width: calc(100vw - 32px);
  padding: 13px 13px 11px 15px; border-radius: var(--graft-r-18); white-space: normal; overflow: hidden;
  background: var(--graft-island-needs); box-shadow: var(--graft-island-edge); letter-spacing: -0.011em;
}
.pill.asking > :not(.ask) { display: none; }
.pill.asking .ask {
  display: flex; flex-direction: column; gap: 10px; pointer-events: auto; animation: ask-in .26s ease both;
  font: 400 var(--graft-fs-md)/1.5 -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", sans-serif;
}
@keyframes ask-in { from { opacity: 0; } to { opacity: 1; } }
.ask p { margin: 0; color: var(--graft-island-ink); overflow-wrap: anywhere; }
.ask input {
  box-sizing: border-box; width: 100%; height: 30px; border: 0; border-radius: var(--graft-r-full); padding: 0 12px;
  background: transparent; box-shadow: inset 0 0 0 1px var(--graft-island-needs-line);
  color: var(--graft-island-ink); font: inherit; font-size: var(--graft-fs-sm); outline: none;
}
.ask input::placeholder { color: var(--graft-island-faint); }
.ask .row { display: flex; align-items: center; gap: 6px; }
.ask button {
  border: 0; border-radius: var(--graft-r-full); padding: 5px 12px; cursor: pointer; background: transparent;
  font: 500 var(--graft-fs-sm)/16px -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", sans-serif;
}
.ask button:hover { background: var(--graft-island-wash); }
.ask button:focus-visible { outline: 1px solid var(--graft-island-focus); outline-offset: 1px; }
.ask button.done {
  color: var(--graft-island-needs-ink); background: var(--graft-island-needs-hot);
  box-shadow: inset 0 0 0 1px var(--graft-island-needs-line);
}
.ask button.cancel { color: var(--graft-island-muted); }
.pill .label {
  all: unset; flex: 0 1 auto; cursor: pointer; overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.pill .spin {
  flex: none; display: inline-grid; grid-template-columns: 3px 3px; gap: 3px;
}
.pill .spin i {
  width: 3px; height: 3px; border-radius: 50%; background: var(--graft-island-dot);
  opacity: .14; animation: ink-wave 1.4s ease-in-out infinite;
}
.pill .spin i:nth-child(2) { animation-delay: .18s; }
.pill .spin i:nth-child(4) { animation-delay: .36s; }
.pill .spin i:nth-child(3) { animation-delay: .54s; }
.pill:not([data-state="thinking"]):not([data-state="working"]) .spin { display: none; }
.pill:not([data-state="thinking"]):not([data-state="working"]):not([data-state="needs"]) .stop { display: none; }
.pill.hold-layout:not([data-state="thinking"]):not([data-state="working"]) .spin { display: inline-grid; visibility: hidden; }
.pill.hold-layout:not([data-state="thinking"]):not([data-state="working"]):not([data-state="needs"]) .stop { display: grid; visibility: hidden; pointer-events: none; }
@keyframes ink-wave { 0%, 100% { opacity: .14; } 40% { opacity: .95; } }
.pill .ic {
  all: unset; width: 24px; height: 24px; flex: none; border-radius: var(--graft-r-full);
  display: grid; place-items: center; cursor: pointer; background: var(--graft-island-line-strong);
  font: 500 var(--graft-fs-xs)/1 -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", sans-serif; color: var(--graft-island-ink);
}
.pill .ic:hover { background: var(--graft-island-wash-24); }
.pill .ic:focus-visible, .pill .label:focus-visible {
  outline: 2px solid var(--graft-island-focus); outline-offset: 2px;
}
iframe {
  position: fixed; left: 0; top: 0; border: 0; background: transparent;
  pointer-events: auto; color-scheme: normal; opacity: 0;
  transform: scale(.2); transform-origin: 0 0;
  transition: opacity .3s ease, transform .45s cubic-bezier(.3, 1.3, .5, 1);
}
iframe.on { opacity: 1; transform: none; }
iframe.off {
  visibility: hidden;
  transition: opacity .2s ease, transform .2s ease, visibility 0s linear .2s;
}
@media (prefers-reduced-motion: reduce) {
  iframe, .pill { transition: none; }
  .pill .spin i, .pill .ask { animation: none; }
}
:host([data-reduced-motion]) iframe, :host([data-reduced-motion]) .pill { transition: none; }
:host([data-reduced-motion]) .pill .spin i, :host([data-reduced-motion]) .pill .ask { animation: none; }
`;

export const OVERLAY_STYLE = ":host { all: initial; }" + CURSOR_TOKEN_CSS + LAYER_STYLE;
