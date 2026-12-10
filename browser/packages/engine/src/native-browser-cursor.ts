// The visible agent cursor and its caption, for the user watching the agent work. Purely
// cosmetic: every update is sent without awaiting, never fails or delays an action, ignores
// pointer input and stays out of the accessibility tree. Animation runs inside the page, so the
// agent moves on while the cursor is still gliding. The painter runs in the extension's isolated
// world (chrome.scripting), never through a CDP evaluation in the page's own world: page scripts
// cannot read its host's expandos, its state or its bus, and no Runtime call is made per frame.
import type { HandoffMeta } from "@browserkit/protocol";
import { CURSOR_SCRIPT_FILE } from "./cursor-page.js";
import {
  BADGE_FALLBACK,
  CURSOR_MARK,
  CURSOR_TOKEN_CSS,
  NEEDS_BADGE,
  NEUTRAL_GLOW,
} from "./cursor-mark.js";
import { engineConfig } from "./engine-config.js";
import { browserSessionOwner, browserSessionTabs } from "./native-browser-session.js";
import { onEngineInstall } from "./native-engine-install.js";
export interface CursorUpdate {
  x?: number;
  y?: number;
  /** Click: press the cursor down and ripple. */
  press?: boolean;
  /** I-beam over editable fields. */
  text?: boolean;
  /** Drag: draw a trail from here to x, y. */
  from?: { x: number; y: number };
  /** Caption pill shown beside the cursor. */
  caption?: string;
  /** Reveal the caption letter by letter (visible typing). */
  typing?: boolean;
  /** Skip if another caption appeared in the last moment (reads must not hide actions). */
  soft?: boolean;
  /** Dim the page around a target rectangle (viewport coordinates). */
  spotlight?: { x: number; y: number; width: number; height: number };
  hideSpotlight?: boolean;
  /** A label anchored to a target rectangle. */
  callout?: {
    x: number;
    y: number;
    width?: number;
    height?: number;
    label: string;
    detail?: string;
  };
  /** Show keys being pressed for a moment. */
  keys?: string[];
  /** Caption is an obvious action (click/type): hide it after ~2 s instead of keeping it. */
  transient?: boolean;
  /** Edge glow around a tab an agent drives. */
  glow?: boolean;
  /** The user has control: dim the glow and stop its pulse. */
  glowDim?: boolean;
  /** Create the overlay for the glow without showing the cursor yet. */
  glowOnly?: boolean;
  /** CSS colour for the glow (hex or rgb()). */
  glowColor?: string;
  /** Initial viewport position when the overlay is recreated after a navigation. */
  start?: { x: number; y: number };
  /** The agent waits for the user: amber cursor and spotlight, no glow, the message as caption. */
  needs?: string | null;
  /** When the hand-off began, so the cursor box shows the wait without its own clock. */
  needsStartedAt?: number | null;
  /** Why the agent waits: a sign-in or check in the way, or a cliff edge (a commitment to approve). */
  needsKind?: string | null;
  /** The commitment a cliff-edge hand-off waits for, in words ("Pay $42.10"). */
  needsAction?: string | null;
  /** The tab is being recorded with the cursor: show only the cursor, nothing else of ours. */
  clean?: boolean;
  /** Summoned cursor: remember this point. Ignored while the agent is already driving it. */
  summon?: boolean;
  /** Jump to x, y instead of gliding (a drag). */
  place?: boolean;
  /** The agent let go: a summoned cursor may glide home. */
  release?: boolean;
  /**
   * The tab the agent drives loaded a new document: show the cursor at `start` with its pill at
   * once (taking over a summoned cursor), instead of waiting for the agent's next step.
   */
  resume?: boolean;
}

/** Where the agent's cursor last was in a tab it drives, and what its pill last said. */
interface Driving {
  x: number;
  y: number;
  caption?: string;
  transient?: boolean;
}
const driving = new Map<number, Driving>();

/** What a driven tab's cursor last showed (for tests and the resume paint). */
export function drivingCursor(tabId: number): Driving | undefined {
  return driving.get(tabId);
}

function noteDriving(tabId: number | undefined, update: Partial<Driving>): void {
  if (tabId === undefined) return;
  const prior = driving.get(tabId);
  const x = update.x ?? prior?.x;
  const y = update.y ?? prior?.y;
  if (x === undefined || y === undefined) return;
  const caption = update.caption ?? prior?.caption;
  driving.set(tabId, {
    x,
    y,
    ...(caption ? { caption } : {}),
    ...((update.caption ? update.transient : prior?.transient) ? { transient: true } : {}),
  });
}

/**
 * The cursor and pill for a driven tab whose page just (re)loaded: at the agent's last point,
 * saying what it last said. Undefined for a tab the agent has not pointed in yet.
 */
export function resumeUpdate(tabId: number): CursorUpdate | undefined {
  const last = driving.get(tabId);
  if (!last) return undefined;
  return {
    resume: true,
    start: { x: last.x, y: last.y },
    caption: last.caption ?? "Working",
    soft: true,
    ...(last.transient ? { transient: true } : {}),
  };
}

export function showAgentCursor(
  debuggee: chrome.debugger.Debuggee,
  x: number,
  y: number,
  press = false,
  extra: Omit<CursorUpdate, "x" | "y" | "press"> = {},
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const tabId = debuggee.tabId;
  const prior = tabId === undefined ? undefined : lastPositions.get(tabId);
  updateAgentCursor(debuggee, {
    ...extra,
    ...(prior && extra.start === undefined ? { start: prior } : {}),
    x: Math.round(x),
    y: Math.round(y),
    press,
  });
  if (tabId !== undefined) lastPositions.set(tabId, { x: Math.round(x), y: Math.round(y) });
  noteDriving(tabId, {
    x: Math.round(x),
    y: Math.round(y),
    ...(extra.caption ? { caption: extra.caption, transient: extra.transient === true } : {}),
  });
}
const lastPositions = new Map<number, { x: number; y: number }>();
// A cursor paint is fire-and-forget. Removing the cursor bumps its tab's epoch, so a paint that
// was already in flight cannot bring the host back after the agent's turn ended.
const epochs = new Map<number, number>();
function cursorEpoch(tabId: number): number {
  return epochs.get(tabId) ?? 0;
}
/** Every tab this worker has painted a cursor host into, with the chat that owned it then.
 * A caption-only tab (a read, a navigation: never pointed in) is on this list too, which the
 * session-owner list alone misses once ownership has moved on. Terminal paths sweep from it. */
const shownTabs = new Map<number, string | undefined>();
/** Chats a sweep already took the cursor from and that have shown nothing since: the attention
 * heartbeat re-reports idle chats every few seconds, and sweeping them again would script into
 * their tabs forever. Showing a cursor for the chat again reopens the sweep. */
const staleCleared = new Set<string>();
function noteShown(tabId: number): void {
  const owner = browserSessionOwner(tabId);
  shownTabs.set(tabId, owner);
  if (owner) staleCleared.delete(owner);
}
/** The tabs whose painted host this worker still owes a terminal cleanup, for one chat or all. */
export function trackedCursorTabs(chatId?: string): number[] {
  return [...shownTabs]
    .filter(([, owner]) => chatId === undefined || owner === chatId)
    .map(([tabId]) => tabId);
}
/** Painted tabs no chat owns now (shown before a bind, or after ownership let go): no per-chat
 * list names them, so any chat's terminal sweep takes them rather than leaving their pill. */
function orphanCursorTabs(): number[] {
  return [...shownTabs]
    .filter(([tabId, owner]) => owner === undefined && browserSessionOwner(tabId) === undefined)
    .map(([tabId]) => tabId);
}
function sweepCursorTabs(chatId?: string): number[] {
  if (chatId === undefined) return trackedCursorTabs();
  return [...trackedCursorTabs(chatId), ...orphanCursorTabs()];
}
onEngineInstall(() => {
  chrome.tabs.onRemoved.addListener((tabId) => {
    lastPositions.delete(tabId);
    driving.delete(tabId);
    epochs.delete(tabId);
    shownTabs.delete(tabId);
  });
});

/** A caption without moving the cursor, e.g. while reading or navigating. It still rides at
 * the tab's last point when there is one, so the pill is never shown beside a cursor the
 * glow-only paint hid: pill and cursor stay one unit for pointer and non-pointer steps alike. */
export function showAgentCaption(debuggee: chrome.debugger.Debuggee, caption: string): void {
  const tabId = debuggee.tabId;
  const prior = tabId === undefined ? undefined : (lastPositions.get(tabId) ?? driving.get(tabId));
  noteDriving(tabId, { caption, transient: false });
  updateAgentCursor(debuggee, {
    caption,
    soft: true,
    ...(prior ? { x: prior.x, y: prior.y } : {}),
  });
}

// Tabs being recorded on video: nothing of ours is drawn, or only the cursor when asked for.
const recording = new Map<number, { cursor: boolean; pill?: boolean }>();
/** cursor: Graft's cursor shows in the recording; pill: its pill, callouts and keys too (no glow). */
export function setTabRecording(
  tabId: number,
  state: { cursor: boolean; pill?: boolean } | undefined,
): void {
  if (state) recording.set(tabId, state);
  else recording.delete(tabId);
  if (state && !state.cursor) void removeAgentCursor(tabId);
  if (state?.cursor) updateAgentCursor({ tabId }, { glow: false });
}
export function tabRecording(tabId: number): { cursor: boolean; pill?: boolean } | undefined {
  return recording.get(tabId);
}

/** The toolbar dot on a tab an agent drives: the product colour, amber while it needs the user.
 * Extensions cannot mark the tab itself, so the dot sits on the toolbar icon of that tab. */
export async function showAgentBadge(tabId: number, needs = false): Promise<void> {
  const glow = await engineConfig.agentGlowColor().catch(() => NEUTRAL_GLOW);
  const color = needs ? NEEDS_BADGE : glow === NEUTRAL_GLOW ? BADGE_FALLBACK : glow;
  await chrome.action.setBadgeText({ tabId, text: " " }).catch(() => undefined);
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined);
}
/** The agent waits for the user: the cursor turns amber, points (spotlight) and says why. */
export function showAgentNeeds(
  tabId: number,
  message: string | null,
  spotlight?: { x: number; y: number; width: number; height: number },
  meta: HandoffMeta = {},
  startedAt?: number,
): void {
  const point = spotlight
    ? {
        x: Math.round(spotlight.x + spotlight.width / 2),
        y: Math.round(spotlight.y + spotlight.height / 2),
      }
    : undefined;
  void showAgentBadge(tabId, message !== null);
  updateAgentCursor(
    { tabId },
    {
      needs: message,
      needsStartedAt: message !== null ? (startedAt ?? null) : null,
      needsKind: message !== null ? (meta.kind ?? null) : null,
      needsAction: message !== null ? (meta.actionLabel ?? null) : null,
      ...(message !== null ? { glow: false } : { glow: true, hideSpotlight: true }),
      ...(spotlight && message !== null ? { spotlight, ...point } : {}),
    },
  );
}

/** The edge glow around a tab an agent drives; dimmed while the user has control. */
export async function showAgentGlow(tabId: number, dim = false): Promise<void> {
  const epoch = cursorEpoch(tabId);
  if (!(await engineConfig.agentGlow().catch(() => true))) return;
  const glowColor = await engineConfig.agentGlowColor().catch(() => NEUTRAL_GLOW);
  if (epoch !== cursorEpoch(tabId)) return;
  // A driven tab that loaded a new page gets its cursor and pill back at once, not on the next step.
  const resume = dim ? undefined : resumeUpdate(tabId);
  updateAgentCursor({ tabId }, { glow: true, glowDim: dim, glowOnly: true, glowColor, ...resume });
}

export function dimAgentGlow(tabId: number, dim: boolean): void {
  updateAgentCursor({ tabId }, { glowDim: dim });
}

export function hideAgentGlow(tabId: number): void {
  updateAgentCursor({ tabId }, { glow: false });
}

/** Dim the page around a target, e.g. for a write confirmation or a hand-off. */
export function showAgentSpotlight(
  debuggee: chrome.debugger.Debuggee,
  rect: { x: number; y: number; width: number; height: number },
): void {
  updateAgentCursor(debuggee, { spotlight: rect });
}

export function hideAgentSpotlight(debuggee: chrome.debugger.Debuggee): void {
  updateAgentCursor(debuggee, { hideSpotlight: true });
}

/** A label anchored to a target, with an optional second line. */
export function showAgentCallout(
  debuggee: chrome.debugger.Debuggee,
  rect: { x: number; y: number; width?: number; height?: number },
  label: string,
  detail?: string,
): void {
  updateAgentCursor(debuggee, {
    callout: { ...rect, label, ...(detail !== undefined ? { detail } : {}) },
  });
}

/** Show the keys being pressed for a moment. */
export function showAgentKeys(debuggee: chrome.debugger.Debuggee, keys: string[]): void {
  updateAgentCursor(debuggee, { keys });
}

function updateAgentCursor(debuggee: chrome.debugger.Debuggee, update: CursorUpdate): void {
  const recorded = debuggee.tabId === undefined ? undefined : recording.get(debuggee.tabId);
  if (recorded && !recorded.cursor) return;
  if (recorded)
    update = recorded.pill ? { ...update, glow: false } : { ...update, clean: true, glow: false };
  const tabId = debuggee.tabId;
  const epoch = tabId === undefined ? 0 : cursorEpoch(tabId);
  void engineConfig
    .hideAgentCursor()
    .catch(() => false)
    .then((hidden) => {
      if (tabId !== undefined && epoch !== cursorEpoch(tabId)) return undefined;
      if (tabId === undefined) return undefined;
      if (hidden) {
        // The cursor was turned off after this tab was painted: the next paint of any kind
        // (a pointer step, a caption-only read, the glow) takes the pill that is already up
        // away with it, instead of leaving it showing beside a cursor that no longer paints.
        if (shownTabs.has(tabId)) void removeAgentCursor(tabId);
        return undefined;
      }
      noteShown(tabId);
      // A terminal sweep landing while this paint was in flight bumps the epoch: the paint
      // may still have recreated the host after the sweep's removal, so take it down again
      // rather than letting the finished run's pill come back.
      const painted = (): Promise<void> | undefined =>
        epoch === cursorEpoch(tabId) ? undefined : removeAgentCursor(tabId);
      return paintIsolated(tabId, update).then(painted, painted);
    })
    .catch(() => undefined);
}

async function paintIsolated(tabId: number, update: CursorUpdate): Promise<void> {
  const target = { tabId, frameIds: [0] };
  const paint = () =>
    chrome.scripting.executeScript({
      target,
      world: "ISOLATED",
      func: callPainter,
      args: [update, CURSOR_TOKEN_CSS, CURSOR_MARK],
    });
  const [first] = await paint();
  if (first?.result === true) return;
  await chrome.scripting.executeScript({ target, world: "ISOLATED", files: [CURSOR_SCRIPT_FILE] });
  await paint();
}
function callPainter(update: object, css: string, mark: object): boolean {
  // Injected with chrome.scripting into the isolated world: no imports, only that world's globals.
  const scope = globalThis as { __cursorPaint?: (u: object, c: string, m: object) => void };
  if (!scope.__cursorPaint) return false;
  scope.__cursorPaint(update, css, mark);
  return true;
}

/** Fade out and remove the cursor in a chat's tabs (all painted tabs without one), e.g. once
 * the agent's turn is over. The session's tabs and every tab this worker painted for the chat
 * are swept, so a caption-only tab the session no longer owns still loses its pill. A chat
 * sweep with nothing painted and nothing new since its last sweep is a no-op: the daemon's
 * idle heartbeat can call this on every snapshot without scripting into tabs forever. */
export async function clearAgentCursors(chatId?: string): Promise<void> {
  if (chatId) {
    if (!sweepCursorTabs(chatId).length && staleCleared.has(chatId)) return;
    staleCleared.add(chatId);
  } else {
    // A global sweep (link down, daemon restart) settles every chat it painted for, so the
    // heartbeat's per-chat sweeps that follow stay no-ops until the chat paints again.
    for (const owner of shownTabs.values()) if (owner) staleCleared.add(owner);
  }
  const tabs = new Set([...browserSessionTabs(chatId), ...sweepCursorTabs(chatId)]);
  await Promise.all([...tabs].map(removeAgentCursor));
}
export async function removeAgentCursor(tabId: number): Promise<void> {
  // A recording that asked for no cursor drops it. Otherwise a summoned cursor glides home.
  const drop = recording.get(tabId)?.cursor === false;
  epochs.set(tabId, cursorEpoch(tabId) + 1);
  shownTabs.delete(tabId);
  // The agent let go of this tab: a later page load there shows no cursor of the run.
  driving.delete(tabId);
  await Promise.resolve()
    .then(() =>
      chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: removeCursor,
        args: [drop],
      }),
    )
    .catch(() => undefined);
}
function removeCursor(drop?: boolean): void {
  // Injected with chrome.scripting into the isolated world the painter runs in: no imports.
  // Every host leaves, in whichever root it was mounted: a page can hold more than one (mounted
  // under documentElement, then reparented or remounted under body), and stopping at the first
  // would orphan the rest with their pills still up.
  const hosts: HTMLElement[] = [];
  const roots: ParentNode[] = [];
  if (document.documentElement) roots.push(document.documentElement);
  if (document.body && document.body !== document.documentElement) roots.push(document.body);
  for (const root of roots)
    for (const child of Array.from(root.children)) {
      const el = child as HTMLElement & { __cursorSurface?: boolean };
      if (el.__cursorSurface) hosts.push(el);
    }
  if (!hosts.length) return;
  let glideHome = false;
  for (const hostEl of hosts) {
    const surface = hostEl as HTMLElement & {
      __s?: { summoned?: boolean; teardown?: () => void };
      __cursorRemoveTimer?: number;
    };
    // A host whose painter state never landed (or already rested away) still leaves the page:
    // removing the element removes its pill with it, whatever state it was in.
    if (!surface.__s) {
      hostEl.remove();
      continue;
    }
    if (!drop && surface.__s.summoned) {
      glideHome = true;
      continue;
    }
    hostEl.style.transition = "opacity 300ms ease";
    hostEl.style.opacity = "0";
    // The timer lives on the host so a paint racing this fade can cancel it (see cursor-page).
    // Teardown rides the same timer: it runs only when the host really leaves, never when a
    // racing paint revives the host and cancels the fade.
    if (surface.__cursorRemoveTimer !== undefined) clearTimeout(surface.__cursorRemoveTimer);
    surface.__cursorRemoveTimer = setTimeout(() => {
      if (surface.__s?.teardown) surface.__s.teardown();
      hostEl.remove();
    }, 320);
  }
  if (glideHome) {
    // A summoned cursor glides home: a command on the isolated-world bus, never on the page's window.
    const scope = globalThis as { __cursorBus?: EventTarget };
    scope.__cursorBus?.dispatchEvent(
      new CustomEvent("cursor-overlay-command", { detail: { x: 0, y: 0, release: true } }),
    );
  }
}
