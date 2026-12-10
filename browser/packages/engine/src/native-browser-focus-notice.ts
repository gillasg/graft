// A foreground switch is never silent. Routine actions (click, fill, goto, screenshot) never
// switch tabs at all, so this banner is only ever painted by the few paths that genuinely need
// the person to see a tab: a hand-off, Chrome's saved sign-ins, a window that was asked for in
// front, Work in front, or an explicit "show me this tab". The banner says why in plain words and
// clears itself, so the person is never left wondering what just took their screen.
import { withLock } from "./native-browser-scheduler.js";

/** The opaque marker the banner host carries, so page scripts cannot look it up by id. */
export const FOCUS_NOTICE_SELECTOR = '[data-v-4b9f2d71="focus-notice"]';

/** Long enough to read, short enough not to linger. The banner is also replaced on every switch. */
export const FOCUS_NOTICE_MS = 7_000;

export type FocusReason =
  | "handoff" // the agent stopped and needs the person in this tab
  | "signin" // Chrome only offers saved logins on a visible tab
  | "visible-window" // the caller asked for this tab or window in front
  | "work-in-front" // the Work in front setting is on
  | "explicit"; // the caller asked for this one tab to be shown

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** The exact sentence the person reads. Same wording in tests, so a silent switch stays a bug. */
export function focusReasonText(reason: FocusReason, detail = ""): string {
  const tail = oneLine(detail).slice(0, 160);
  switch (reason) {
    case "handoff":
      return tail
        ? `Graft is switching this tab to front because it needs you here: ${tail}`
        : "Graft is switching this tab to front because it needs you here.";
    case "signin":
      return "Graft is switching this tab to front because Chrome only offers saved sign-ins on a visible tab. It switches back when done.";
    case "visible-window":
      return "Graft is switching this tab to front because you asked for a visible window.";
    case "work-in-front":
      return "Graft is switching this tab to front because Work in front is on.";
    case "explicit":
      return "Graft is switching this tab to front because you asked to see it.";
  }
}

export interface FocusNoticeDetail {
  text: string;
  ms: number;
}

/** Paints the banner in the tab's isolated world. Self-contained: chrome.scripting sends its source. */
export function paintFocusNotice(detail: FocusNoticeDetail): void {
  const old = document.querySelector('[data-v-4b9f2d71="focus-notice"]');
  if (old) old.remove();
  const host = document.createElement("div");
  host.setAttribute("data-v-4b9f2d71", "focus-notice");
  host.style.cssText =
    "position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;pointer-events:none";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent =
    ":host{all:initial}" +
    ".n{box-sizing:border-box;max-width:min(560px,calc(100vw - 32px));padding:10px 14px;border-radius:14px;" +
    "background:#14161b;color:#f4f2ec;box-shadow:0 8px 24px rgba(0,0,0,.28),inset 0 0 0 1px rgba(244,242,236,.14);" +
    "font:500 13px/1.45 -apple-system,BlinkMacSystemFont,system-ui,Segoe UI,sans-serif;letter-spacing:-.01em;" +
    "display:flex;gap:8px;align-items:flex-start}" +
    ".d{width:7px;height:7px;border-radius:50%;background:#e0a64b;flex:0 0 auto;margin-top:6px}";
  const row = document.createElement("div");
  row.className = "n";
  row.setAttribute("role", "status");
  row.setAttribute("aria-live", "polite");
  const dot = document.createElement("span");
  dot.className = "d";
  const text = document.createElement("span");
  text.textContent = detail.text;
  row.append(dot, text);
  root.append(style, row);
  (document.documentElement || document.body).append(host);
  const timer = setTimeout(() => host.remove(), detail.ms);
  host.addEventListener("x-remove", () => clearTimeout(timer));
}

/** Shows the reason in the tab before it comes forward. A tab we cannot script just stays silent. */
export async function announceForeground(
  tabId: number,
  reason: FocusReason,
  detail = "",
): Promise<void> {
  if (!chrome.scripting?.executeScript) return;
  await chrome.scripting
    .executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: paintFocusNotice,
      args: [{ text: focusReasonText(reason, detail), ms: FOCUS_NOTICE_MS }],
    })
    .catch(() => undefined);
}

/**
 * The one foreground switch: the banner first, then the tab and its window come forward under the
 * window lock. Only genuine foreground paths call this; routine actions never do.
 */
export async function switchToForeground(
  tabId: number,
  windowId: number,
  reason: FocusReason,
  detail = "",
): Promise<void> {
  await announceForeground(tabId, reason, detail);
  await withLock(`window:${windowId}`, async () => {
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    await chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
  });
}
