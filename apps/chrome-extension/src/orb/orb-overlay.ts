import {
  CURSOR_INSTALL,
  ORB_BOX_MODE,
  type OrbBoxMode,
  type OrbToContent,
  type OrbVisualState,
} from "./orb-messages.js";
import {
  CURSOR_CAPTION_EVENT,
  CURSOR_COMMAND_EVENT,
  CURSOR_HANDOFF_EVENT,
  CURSOR_STATE_EVENT,
  cursorBus,
  setOverlayOwnsPill,
  setOverlayTakesHandoff,
  type HandoffIslandRequest,
} from "@browserkit/engine/cursor-bus";
import {
  UNIFIED_OVERLAY_ATTR,
  UNIFIED_OVERLAY_VALUE,
  pillBeside,
} from "@browserkit/engine/cursor-mark";
import type { OrbBox, OrbCursorStep } from "./orb-run.js";
import type { OrbLayout } from "./orb-messages.js";
import { OVERLAY_STYLE } from "./orb-overlay-style.js";
import { escapeAction, tuckOnPageChange, type EscapeAction } from "./orb-box-rules.js";
import { AWAY_EVENTS, FOCUS_TOUCH_MS, anchoredPlace } from "./orb-overlay-parts.js";
import { handoffHidesRun, handoffShowing, watchHandoffAsk } from "./orb-handoff-watch.js";
import { handoffRequest, islandPlace } from "./orb-handoff-island.js";
import {
  loadOrbPosition,
  saveOrbPosition,
  watchOrbPosition,
  type OrbPosition,
} from "./orb-position.js";

// The cursor's hit target and its one box. The glyph is the shared page cursor (one shape for the
// summon and for the agent's steps). This layer remembers where it was left, drags it, and steps
// out of the way while the agent drives that same glyph. The box is a single frame that morphs:
// open, it is the compose field, the answer or the live transcript; folded while a run goes on, it
// is the one-line working bar beside the cursor, or the compact hand-off ask. It never swaps to a
// second surface. Nothing here ever dims or blurs the page. A finished run's bar fades after a
// few seconds unless hovered. A recording hides this layer; the engine decides about the glyph.

const DEFAULT_PANEL = { width: 400, height: 96 };
/** Pointer summon: 400px to compose, 440px for an answer. Keyboard summon: 480px, centred. */
export const BOX_WIDTH = {
  compose: 400,
  answer: 440,
  /** An answer with a 4–5 column table: room for it, never wider than the viewport allows. */
  wide: 560,
  keyboard: 480,
  teach: 340,
  handoff: 340,
  transcript: 440,
} as const;
/** The working line hugs its words, from this narrow up to the compose width. */
const WORKING_MIN = 120;
/** The box keeps this far inside the viewport, and opens this far from the pointer: close enough
 * that the stemless arrow and its box read as one companion. */
const EDGE = 16;
const POINTER_GAP = 6;
/** Transparent room orb.html keeps around the box (`#root` padding), so its rounded corners and
 * shadow never clip at the frame's edge. The frame is this much larger on every side. */
export const FRAME_PAD = 16;
const DRAG_SLOP = 4;
const HIT_SIZE = 32;
const RESULT_MS = 6000;

interface Point {
  x: number;
  y: number;
}

// The cursor publishes its position and presence on the isolated-world bus; the page DOM has
// no id, class or attribute for it. Cache the latest values here in the isolated world.
let cursorPoint: Point | undefined;
let cursorPresent = false;
/** Overlays whose paused loop should run again when the cursor moves or comes and goes. */
const sleepers = new Set<() => void>();
cursorBus().addEventListener(CURSOR_STATE_EVENT, (event) => {
  const detail = (event as CustomEvent<{ present?: boolean; point?: Point }>).detail;
  if (!detail) return;
  cursorPresent = detail.present !== false;
  if (detail.point && Number.isFinite(detail.point.x) && Number.isFinite(detail.point.y))
    cursorPoint = detail.point;
  for (const wake of sleepers) wake();
});

/** Nothing left to animate: the loop can pause until something changes. */
export function overlaySettled(input: {
  acting: boolean;
  dragging: boolean;
  releasePending: boolean;
  cursorPresent: boolean;
  point: Point;
  target: Point;
}): boolean {
  return (
    !input.acting &&
    !input.dragging &&
    !input.releasePending &&
    input.cursorPresent &&
    Math.abs(input.target.x - input.point.x) < 0.25 &&
    Math.abs(input.target.y - input.point.y) < 0.25
  );
}

export class OrbOverlay {
  private readonly host = document.createElement("div");
  private readonly hit = document.createElement("button");
  private readonly frame = document.createElement("iframe");
  private label = "";
  private readonly systemReducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private reducedMotion = this.systemReducedMotion;
  private state: OrbVisualState = "listening";
  private position: OrbPosition = { left: 56, bottom: 56 };
  private point: Point;
  private target: Point;
  private panel = DEFAULT_PANEL;
  private open = false;
  /** How the box was summoned and what it shows now: decides its width and where it sits. */
  private keyboard = false;
  private layout: OrbLayout = "compose";
  /** The run points at what needs the user: the cursor waits beside it (no dim, no blur). */
  private pointing = false;
  private acting = false;
  private hovered = false;
  private fadeTimer = 0;
  private drag: { start: Point; moved: boolean } | undefined;
  private readonly timers = new Set<number>();
  private readonly stopWatching: () => void;
  private raf = 0;
  /** Frame cap: the cursor eases over hundreds of ms, so 30 fps is already more than enough. */
  private frameLast = 0;
  private readonly frameGap = 1000 / 30;
  private pageTouchedAt = 0;
  /** Closed, with a run (or its hand-off) still showing: the box is the one-line bar. */
  private folded = false;
  /** A finished run's bar faded away unhovered. */
  private faded = false;
  /** Where the folded bar sat: the box opens from here, in place, and folds back to it. */
  private anchor: Point | undefined;
  private modeKey = "";
  private frameW = -1;
  private frameH = -1;
  /** False until the saved position loads, so a new page never shows the cursor sliding in. */
  private placed = false;
  private summonKey = "";
  private arming = false;
  private releasePending = false;
  private recording = false;
  /** The engine's hand-off card is on the page: it is the one surface, this layer steps aside. */
  private handoffAsk = false;
  private readonly stopHandoffWatch: () => void;
  /** The hand-off the engine handed this box: it asks in the same frame, then folds back. */
  private handoff: HandoffIslandRequest | undefined;

  constructor(
    readonly tabId: number,
    nonce: string,
  ) {
    this.buildDom(nonce);
    this.point = this.target = this.home();
    void loadOrbPosition().then((position) => {
      this.position = position;
      this.point = { ...this.home() };
      this.target = this.home();
      this.placed = true;
      this.wake();
    });
    sleepers.add(this.wake);
    this.stopWatching = watchOrbPosition((position) => this.moveHome(position));
    this.stopHandoffWatch = watchHandoffAsk(document, (on) => this.setHandoffAsk(on));
    cursorBus().addEventListener(CURSOR_CAPTION_EVENT, this.onCaption);
    cursorBus().addEventListener(CURSOR_HANDOFF_EVENT, this.onHandoff);
    setOverlayTakesHandoff(true);
    addEventListener("resize", this.resize);
    for (const kind of AWAY_EVENTS) document.addEventListener(kind, this.clickAway, true);
    document.addEventListener("focusin", this.focusMoved, true);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.onVisibility();
  }

  /** The layer's host, so point-and-command can look past it. */
  get element(): HTMLElement {
    return this.host;
  }

  get bubbleOpen(): boolean {
    return this.open;
  }

  /** Keeps the cursor on screen after the box closes while a run is still going. */
  get running(): boolean {
    return ["thinking", "working", "needs", "paused"].includes(this.state);
  }

  /** `keyboard` set: a fresh summon, which opens beside the pointer or centred, not in place. */
  showBubble(focus = true, keyboard?: boolean): void {
    if (keyboard !== undefined) {
      this.keyboard = keyboard;
      if (!this.open) this.anchor = undefined;
    }
    this.open = true;
    this.updateBox();
    this.reveal();
    if (focus) {
      // Twice: now, and once the frame is painted, so typing lands in the field, not the page.
      this.frame.focus();
      requestAnimationFrame(() => {
        if (this.open) this.frame.focus();
      });
    }
    this.wake();
  }

  hideBubble(): void {
    this.open = false;
    this.updateBox();
    this.wake();
  }

  private reveal(): void {
    // Match the host page's colour scheme so Chromium never paints a white canvas behind the
    // frame on a dark page (or a dark one on a light page); `normal` falls back to both.
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    this.frame.style.colorScheme = scheme && scheme !== "normal" ? scheme : "light dark";
    this.frame.classList.remove("off");
    requestAnimationFrame(() => this.frame.classList.add("on"));
  }

  private conceal(): void {
    this.anchor = undefined;
    this.frame.classList.remove("on");
    this.later(() => {
      if (!this.open && !this.folded) this.frame.classList.add("off");
    }, 450);
  }

  apply(message: OrbToContent): void {
    this.wake();
    if (message.kind === "graft.orb.visual") this.setVisual(message.state, message.label);
    else if (message.kind === "graft.orb.cursor") this.streamTo(message.steps);
    else if (message.kind === "graft.orb.spotlight") this.spotlight(message.box);
    else if (message.kind === "graft.orb.panel") {
      this.layout = message.layout ?? "compose";
      this.panel = {
        width: boxWidth(this.layout, this.keyboard, message.width - FRAME_PAD * 2),
        // The reported height includes the frame's padding; the panel is the box itself.
        height: clampSize(message.height - FRAME_PAD * 2, 32, innerHeight - EDGE * 2),
      };
    } else if (message.kind === "graft.orb.prefs") this.setReducedMotion(message.reduceMotion);
    else if (message.kind === "graft.orb.expand") this.showBubble(true);
    else if (message.kind === "graft.orb.mode-ask") this.tellBox(true);
  }

  /** A recording hides the pill and the box. The shared glyph follows the engine's own rule. */
  setRecording(on: boolean): void {
    this.recording = on;
    // A recorded tab shows nothing of ours: the engine's own rule decides about its card there.
    setOverlayTakesHandoff(!on);
    this.host.style.display = on ? "none" : "";
    if (!on) this.ensureCursor();
    this.updateBox();
    this.wake();
  }

  /** One box: open, folded to the working bar (or the hand-off ask), or gone. */
  private updateBox(): void {
    const aside = handoffHidesRun(this.state, this.handoffAsk) && !this.handoff;
    const folded = this.foldTo(aside);
    this.syncMarks(aside);
    this.tellBox();
    // The one working surface beside the cursor: this box while it shows a run still going (or
    // asks for one); the page painter's own pill otherwise. Never both, never neither.
    const owns = Boolean(this.handoff) || (this.running && (folded || this.open || aside));
    setOverlayOwnsPill(!this.recording && owns);
    this.wake();
  }

  /** Folds to the bar (or the hand-off) while closed with a run showing; else hides. */
  private foldTo(aside: boolean): boolean {
    const wanted = Boolean(this.handoff) || this.barWanted(aside);
    const folded = !this.open && !this.recording && wanted;
    if (folded !== this.folded) {
      this.folded = folded;
      if (folded) this.reveal();
    }
    if (!this.open && !folded) this.conceal();
    return folded;
  }

  /** The working bar outside a hand-off: a run with words to show while the box is closed. */
  private barWanted(aside: boolean): boolean {
    return this.state !== "listening" && this.label !== "" && !aside && !this.faded;
  }

  private syncMarks(aside: boolean): void {
    // No hit target (and so no stray pointer) while the agent drives or the box is open.
    this.host.toggleAttribute("data-run", this.state === "thinking" || this.state === "working");
    this.host.toggleAttribute("data-open", this.open);
    this.host.toggleAttribute("data-folded", this.folded);
    // The page's own card (the box steps aside) or this box asking in place: either way the user
    // is being asked. `data-ask` names both, so a probe (and any later surface) sees one state.
    this.host.toggleAttribute("data-handoff", aside);
    this.host.toggleAttribute(
      "data-ask",
      handoffShowing({ boxHandoff: Boolean(this.handoff), askOnPage: aside }),
    );
  }

  /** Tells this tab's orb.html whether it is folded and what the hand-off asks. */
  private tellBox(force = false): void {
    const mode: OrbBoxMode = {
      kind: ORB_BOX_MODE,
      folded: this.folded && !this.open,
      handoff: this.handoff ?? null,
      caption: this.running ? this.label : "",
    };
    const key = JSON.stringify(mode);
    if (key === this.modeKey && !force) return;
    this.modeKey = key;
    if (chrome.runtime?.id) void chrome.runtime.sendMessage(mode).catch(() => undefined);
  }

  /** The hand-off card came or went: the box steps aside, then straight back. */
  private setHandoffAsk(on: boolean): void {
    if (on === this.handoffAsk) return;
    this.handoffAsk = on;
    this.updateBox();
  }

  /** The setting in Graft adds to the system's reduce-motion; it never turns that off. */
  private setReducedMotion(on: boolean): void {
    this.reducedMotion = on || this.systemReducedMotion;
    this.host.toggleAttribute("data-reduced-motion", this.reducedMotion);
  }

  destroy(): void {
    sleepers.delete(this.wake);
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const timer of this.timers) clearTimeout(timer);
    clearTimeout(this.fadeTimer);
    removeEventListener("resize", this.resize);
    for (const kind of AWAY_EVENTS) document.removeEventListener(kind, this.clickAway, true);
    document.removeEventListener("focusin", this.focusMoved, true);
    cursorBus().removeEventListener(CURSOR_CAPTION_EVENT, this.onCaption);
    cursorBus().removeEventListener(CURSOR_HANDOFF_EVENT, this.onHandoff);
    setOverlayTakesHandoff(false);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.stopWatching();
    this.stopHandoffWatch();
    this.host.remove();
    setOverlayOwnsPill(false);
    if (!cursorPresent) return;
    if (this.acting)
      cursorBus().dispatchEvent(
        new CustomEvent(CURSOR_COMMAND_EVENT, { detail: { x: 0, y: 0, release: true } }),
      );
    else cursorPresent = false;
  }

  private buildDom(nonce: string): void {
    const shadow = this.host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = OVERLAY_STYLE;
    const layer = document.createElement("div");
    layer.className = "layer";
    this.hit.className = "hit";
    this.hit.type = "button";
    this.hit.setAttribute("aria-label", "Graft");
    this.hit.addEventListener("pointerdown", this.dragStart);
    const url = new URL(chrome.runtime.getURL("orb.html"));
    url.searchParams.set("tabId", String(this.tabId));
    url.hash = nonce;
    this.frame.src = url.href;
    this.frame.title = "Graft";
    this.frame.className = "off";
    this.frame.setAttribute("allowtransparency", "true");
    this.frame.addEventListener("mouseenter", () => {
      this.hovered = true;
    });
    this.frame.addEventListener("mouseleave", () => {
      this.hovered = false;
      this.scheduleFade();
    });
    layer.append(this.hit, this.frame);
    shadow.append(style, layer);
    // An extension reload leaves the old script's cursor on the page with nothing driving it.
    const unified = "[" + UNIFIED_OVERLAY_ATTR + '="' + UNIFIED_OVERLAY_VALUE + '"]';
    for (const stale of document.querySelectorAll(unified)) stale.remove();
    // One opaque, unbranded marker: the engine leaves this subtree out of the page state the
    // agent reads, and its value says it is the one overlay (cursor + box).
    this.host.setAttribute(UNIFIED_OVERLAY_ATTR, UNIFIED_OVERLAY_VALUE);
    this.host.setAttribute("aria-hidden", "true");
    document.documentElement.append(this.host);
  }

  private setVisual(state: OrbVisualState, label: string): void {
    const wasRunning = this.state === "thinking" || this.state === "working";
    this.state = state;
    this.label = state === "listening" ? "" : label;
    if (state !== "working") this.showCursor();
    if (state !== "needs") this.spotlight(null);
    this.faded = false;
    this.updateBox();
    clearTimeout(this.fadeTimer);
    this.scheduleFade();
    // A question or finished answer comes back to the user even after navigation or agent clicks
    // folded the box to the working bar; it opens in place, and focus stays put.
    const expandAnswer = (state === "done" || state === "error") && wasRunning;
    if ((state === "needs" || expandAnswer) && !this.open) this.showBubble(false);
  }

  /** A finished bar goes after a few seconds, unless hovered or opened. */
  private scheduleFade(): void {
    if (this.state !== "done" && this.state !== "error") return;
    clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(() => {
      if (this.hovered || this.open) return;
      this.faded = true;
      this.updateBox();
    }, RESULT_MS);
  }

  /** The agent acts in this page: stop writing the summon so the engine drives the same glyph. */
  private streamTo(steps: readonly OrbCursorStep[]): void {
    if (!steps[0] || this.acting) return;
    this.acting = true;
    this.hit.hidden = true;
    this.updateBox();
  }

  private showCursor(): void {
    this.hit.hidden = false;
    if (this.state === "needs") {
      this.acting = false;
      return;
    }
    this.releasePending = this.acting;
    this.acting = false;
    if (!this.pointing) this.target = this.home();
  }

  /** The cursor waits beside what needs the user. The page itself is never dimmed or blurred. */
  private spotlight(box: OrbBox | null): void {
    if (!box) {
      this.pointing = false;
      this.target = this.home();
      return;
    }
    this.pointing = true;
    this.showCursor();
    // The cursor waits beside what needs the user.
    this.target = this.clampPoint({ x: box.x - 26, y: box.y + box.height / 2 });
  }

  private home(): Point {
    return this.clampPoint({ x: this.position.left, y: innerHeight - this.position.bottom });
  }

  private moveHome(position: OrbPosition): void {
    this.position = position;
    if (!this.pointing && !this.acting) this.target = this.home();
    this.wake();
  }

  private readonly dragStart = (event: PointerEvent): void => {
    if (event.button !== 0 || this.acting) return;
    event.preventDefault();
    this.hit.setPointerCapture(event.pointerId);
    this.drag = { start: { x: event.clientX, y: event.clientY }, moved: false };
    this.hit.addEventListener("pointermove", this.dragMove);
    this.hit.addEventListener("pointerup", this.dragEnd, { once: true });
    this.wake();
  };

  private readonly dragMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) return;
    const far = Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y);
    if (far > DRAG_SLOP) drag.moved = true;
    if (!drag.moved) return;
    this.target = this.point = this.clampPoint({ x: event.clientX, y: event.clientY });
    this.wake();
  };

  private readonly dragEnd = (): void => {
    this.hit.removeEventListener("pointermove", this.dragMove);
    const moved = this.drag?.moved === true;
    this.drag = undefined;
    this.wake();
    if (!moved) {
      this.anchor = undefined;
      if (this.open) this.hideBubble();
      // A click on the cursor is a pointer summon: open beside it, even after a keyboard one.
      else this.showBubble(true, false);
      return;
    }
    this.position = {
      left: Math.round(this.point.x),
      bottom: Math.round(innerHeight - this.point.y),
    };
    void saveOrbPosition(this.position);
  };

  /** A click anywhere on the page (not in the box or on the cursor) collapses the box. Heard on
   * the document in the capture phase, as pointer, mouse and touch, so a page that swallows one
   * of them (a login modal) still lets it through. */
  private readonly clickAway = (event: Event): void => {
    if (event.composedPath().includes(this.host)) return;
    this.pageTouchedAt = Date.now();
    if (!this.open || this.layout === "teach") return;
    this.hideBubble();
  };

  /**
   * Focus moved into the page with no click there: a site's modal pulling focus back to itself.
   * The open box takes it back, so typing and Enter keep landing in the box.
   */
  private readonly focusMoved = (event: FocusEvent): void => {
    if (!this.open || event.composedPath().includes(this.host)) return;
    if (Date.now() - this.pageTouchedAt < FOCUS_TOUCH_MS) return;
    this.frame.focus();
  };

  /** What Esc does on the page: stop the run when the box or the pill has focus, else tuck. */
  escapeAction(): EscapeAction {
    const working = this.state === "thinking" || this.state === "working";
    const ours = this.open || document.activeElement === this.host;
    return escapeAction({ running: working && ours, open: this.open });
  }

  /** The page changed under an open box without a reload (a single-page app's navigation). */
  pageChanged(): void {
    const { open, state, layout } = this;
    if (tuckOnPageChange({ open, state, layout })) this.hideBubble();
  }

  /** A hidden tab does no cursor work at all; visibilitychange restarts the loop. */
  private readonly onVisibility = (): void => {
    if (document.hidden) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else {
      this.frameLast = 0;
      this.wake();
    }
  };

  /** Runs the loop again after it paused on a settled cursor; a no-op while it is running. */
  private readonly wake = (): void => {
    if (this.raf || document.hidden) return;
    this.raf = requestAnimationFrame(this.tick);
  };

  private readonly tick = (time: number): void => {
    this.raf = 0;
    if (document.hidden) return;
    if (time - this.frameLast >= this.frameGap - 4) {
      this.frameLast = time;
      if (!this.acting) this.ensureCursor();
      const ease = this.reducedMotion ? 1 : 0.16;
      this.point.x += (this.target.x - this.point.x) * ease;
      this.point.y += (this.target.y - this.point.y) * ease;
      if (!this.acting && this.state !== "needs")
        this.writeSummon(this.drag?.moved === true, this.releasePending);
      this.releasePending = false;
      this.placeChrome(this.glyphPoint());
      if (this.settled()) return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private settled(): boolean {
    return overlaySettled({
      acting: this.acting,
      dragging: this.drag !== undefined,
      releasePending: this.releasePending,
      cursorPresent,
      point: this.point,
      target: this.target,
    });
  }

  /** Open: beside the pointer, keyboard-centred, Teach's bottom pill, or grown in place from
   * where the folded bar sat. Folded: the bar rides beside the cursor; a hand-off sits by its target. */
  private placeFrame(at: Point): void {
    if (!this.open && !this.folded) return; // the closed box is hidden; don't lay it out
    const width = Math.min(this.frameWidth(), Math.max(WORKING_MIN, innerWidth - EDGE * 2));
    const { height } = this.panel;
    const place = this.boxPlace(at, width, height);
    const frameW = width + FRAME_PAD * 2;
    const frameH = height + FRAME_PAD * 2;
    if (frameW !== this.frameW) {
      this.frame.style.width = frameW + "px";
      this.frameW = frameW;
    }
    if (frameH !== this.frameH) {
      this.frame.style.height = frameH + "px";
      this.frameH = frameH;
    }
    this.frame.style.left = place.left - FRAME_PAD + "px";
    this.frame.style.top = place.top - FRAME_PAD + "px";
    this.frame.style.transformOrigin = place.origin;
  }

  /** Width follows the current summon; the working bar and the hand-off hug their words. */
  private frameWidth(): number {
    const hugs = this.folded || this.layout === "working";
    return hugs ? this.panel.width : boxWidth(this.layout, this.keyboard);
  }

  private boxPlace(at: Point, width: number, height: number): Place {
    const viewport = { width: innerWidth, height: innerHeight };
    if (this.open && this.layout === "teach")
      return framePlace({ at, width, height, viewport, mode: "teach" });
    // Every open face grows from one top-left corner, so compose → working bar → transcript is
    // the same box changing size in place, never a jump.
    if (this.open && this.anchor)
      return anchoredPlace(this.anchor, { width, height }, viewport, EDGE);
    if (this.open) {
      const place = framePlace({
        at,
        width,
        height,
        viewport,
        mode: this.keyboard ? "keyboard" : "pointer",
      });
      this.anchor = { x: place.left, y: place.top };
      return place;
    }
    const size = { w: width, h: height };
    const view = { w: innerWidth, h: innerHeight };
    // The bar and the cursor are one unit: it rides beside the cursor's tip wherever the agent
    // moves it, flipped and clamped inside the viewport. A hand-off sits beside its target.
    const spot = this.handoff
      ? islandPlace({
          ...(this.handoff.box ? { box: this.handoff.box } : {}),
          from: this.anchor ?? pillBeside(at, size, view, EDGE),
          size,
          viewport: view,
        })
      : pillBeside(at, size, view, EDGE);
    this.anchor = spot;
    return { left: spot.x, top: spot.y, origin: "0 0" };
  }

  private placeChrome(at: Point): void {
    const { x, y } = at;
    this.hit.style.visibility = this.placed ? "" : "hidden";
    this.hit.style.transform = `translate(${x - HIT_SIZE / 2}px, ${y - HIT_SIZE / 2}px)`;
    this.placeFrame(at);
  }

  private readonly onHandoff = (event: Event): void => {
    this.handoff = handoffRequest((event as CustomEvent<unknown>).detail);
    this.updateBox();
  };

  private readonly onCaption = (event: Event): void => {
    const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
    if (typeof text !== "string" || !text || !this.running) return;
    this.label = text;
    this.updateBox();
    this.wake();
  };

  private glyphPoint(): Point {
    return cursorPoint ?? this.point;
  }

  private writeSummon(place: boolean, release: boolean): void {
    if (!cursorPresent) return;
    const x = Math.round(this.target.x);
    const y = Math.round(this.target.y);
    const key = JSON.stringify({ x, y, place, release: false });
    if (key === this.summonKey && !release) return;
    this.summonKey = key;
    cursorBus().dispatchEvent(
      new CustomEvent(CURSOR_COMMAND_EVENT, { detail: { x, y, place, release } }),
    );
  }

  private ensureCursor(): void {
    if (this.arming || this.acting || !chrome.runtime?.id) return;
    if (cursorPresent) return;
    this.arming = true;
    const home = this.home();
    void chrome.runtime
      .sendMessage({ kind: CURSOR_INSTALL, x: Math.round(home.x), y: Math.round(home.y) })
      .catch(() => undefined)
      .finally(() => {
        this.later(() => {
          this.arming = false;
        }, 400);
      });
  }

  private clampPoint(point: Point): Point {
    return {
      x: clampSize(point.x, 12, innerWidth - 24),
      y: clampSize(point.y, 12, innerHeight - 40),
    };
  }

  private readonly resize = (): void => {
    this.target = this.pointing ? this.clampPoint(this.target) : this.home();
    this.wake();
  };

  private later(run: () => void, ms: number): void {
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }
}

/** `measured`: the working line's own width (it hugs its words), between 120 and the compose width. */
export function boxWidth(layout: OrbLayout, keyboard: boolean, measured?: number): number {
  if (layout === "teach") return BOX_WIDTH.teach;
  if (layout === "handoff") return BOX_WIDTH.handoff;
  if (layout === "transcript") return keyboard ? BOX_WIDTH.keyboard : BOX_WIDTH.transcript;
  if (layout === "working")
    return clampSize(
      Math.ceil(measured && Number.isFinite(measured) ? measured : BOX_WIDTH.compose),
      WORKING_MIN,
      keyboard ? BOX_WIDTH.keyboard : BOX_WIDTH.compose,
    );
  if (layout === "wide") return BOX_WIDTH.wide;
  if (keyboard) return BOX_WIDTH.keyboard;
  return layout === "answer" ? BOX_WIDTH.answer : BOX_WIDTH.compose;
}

/**
 * Where the box sits. Pointer: 6px beside the pointer, flipped left or up when it would overflow.
 * Keyboard: centred horizontally in the upper third (top at 22vh), no pointer offset. Teach: a
 * pill at the bottom centre; the working pill in the bottom-right corner. Always whole, 16px inside the viewport.
 */
export function framePlace(input: {
  at: Point;
  width: number;
  height: number;
  viewport: { width: number; height: number };
  mode: "pointer" | "keyboard" | "teach" | "working";
}): Place {
  const { at, width, height, viewport, mode } = input;
  const maxLeft = Math.max(EDGE, viewport.width - width - EDGE);
  const maxTop = Math.max(EDGE, viewport.height - height - EDGE);
  if (mode === "keyboard")
    return {
      left: clampSize((viewport.width - width) / 2, EDGE, maxLeft),
      top: clampSize(Math.round(viewport.height * 0.22), EDGE, maxTop),
      origin: "50% 0",
    };
  // The working pill parks in the bottom-right corner, 18px in: centred headings and centred
  // submit buttons (Cloudflare's Continue) both stay uncovered while the agent works.
  if (mode === "working")
    return {
      left: clampSize(viewport.width - width - WORKING_INSET, EDGE, maxLeft),
      top: clampSize(viewport.height - height - WORKING_INSET, EDGE, maxTop),
      origin: "100% 100%",
    };
  // Teach sits at the bottom centre, clear of the page's middle.
  if (mode === "teach")
    return {
      left: clampSize((viewport.width - width) / 2, EDGE, maxLeft),
      top: clampSize(viewport.height - height - 24, EDGE, maxTop),
      origin: "50% 100%",
    };
  const right = at.x + POINTER_GAP + width <= viewport.width - EDGE;
  const below = at.y + POINTER_GAP + height <= viewport.height - EDGE;
  const left = right ? at.x + POINTER_GAP : at.x - POINTER_GAP - width;
  const top = below ? at.y + POINTER_GAP : at.y - POINTER_GAP - height;
  return {
    left: clampSize(left, EDGE, maxLeft),
    top: clampSize(top, EDGE, maxTop),
    origin: `${right ? "0" : "100%"} ${below ? "0" : "100%"}`,
  };
}

const WORKING_INSET = 18;

interface Place {
  left: number;
  top: number;
  origin: string;
}

function clampSize(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
