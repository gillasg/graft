// The cursor box's small decisions, kept pure so they can be tested without a browser: which chat a
// tab's box opens on, what Esc does, when the box tucks itself away, whether a send still holds the
// composer, and what an unsent draft is kept as.

/** The site a page belongs to (host without `www.`), or "" for anything that is not a web page. */
export function siteOf(url: string | undefined): string {
  if (!url || !/^https?:/.test(url)) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export interface RememberedChoice {
  /** This tab's own chat, "" when the tab chose a blank one, undefined when it never had one. */
  own?: string;
  ownSite?: string;
  /** The chat last used in the box anywhere. */
  last?: string;
  lastSite?: string;
  /** The site the box is opening on now. */
  site: string;
  /** A run is still going in this tab. */
  running: boolean;
}

/**
 * The chat a box opens on, scoped to its own tab. This tab's chat on this site (or its run still
 * going) is kept; a different site starts fresh, so an old answer from another site never comes
 * back over a new one. A tab that never had a chat starts fresh too — the chat last used in
 * another tab is never pulled across, so a first message here can never land in that tab's work.
 */
export function chatOnOpen(choice: RememberedChoice): { chatId?: string; borrowed: boolean } {
  if (choice.own !== undefined) {
    if (!choice.own) return { borrowed: false };
    if (choice.running || sameSite(choice.ownSite, choice.site))
      return { chatId: choice.own, borrowed: false };
    return { borrowed: false };
  }
  return { borrowed: false };
}

/** An unknown stored site (saved before sites were kept) counts as a different one. */
function sameSite(stored: string | undefined, site: string): boolean {
  return Boolean(stored) && Boolean(site) && stored === site;
}

/**
 * The side panel chose what its window shows. The box follows it when it was showing the same chat
 * as the panel and is not mid-send: `+` in the panel gives the box a blank chat too.
 */
export function followPanel(input: {
  before: string | undefined;
  after: string | undefined;
  boxChat: string | undefined;
  busy: boolean;
}): { follow: false } | { follow: true; chatId?: string } {
  if (input.busy || input.after === input.boxChat) return { follow: false };
  if (!input.boxChat || input.before !== input.boxChat) return { follow: false };
  return input.after ? { follow: true, chatId: input.after } : { follow: true };
}

export type EscapeAction = "stop" | "hide" | "none";

/** Esc stops a run going on here; with nothing running it tucks the open box away. */
export function escapeAction(state: { running: boolean; open: boolean }): EscapeAction {
  if (state.running) return "stop";
  return state.open ? "hide" : "none";
}

/** States in which the box shows a run that is still going. */
export function isRunningState(state: string): boolean {
  return state === "thinking" || state === "working" || state === "needs" || state === "paused";
}

/** After an answer, leaving the page tucks the box away instead of stranding it over the new one.
 * A run still going, or Teach, keeps it. An unsent draft is kept per tab, so nothing is lost. */
export function tuckOnPageChange(input: { open: boolean; state: string; layout: string }): boolean {
  return input.open && input.layout !== "teach" && !isRunningState(input.state);
}

/** The composer is held only while a message is being handed to Graft, never for a whole run. */
export const SEND_HOLD_MS = 15_000;

/**
 * Summoned from the keyboard, the box only takes text the user selected: whatever happens to sit
 * under an idle mouse pointer is not what they meant.
 */
export function summonTarget<T extends { selection: boolean }>(
  keyboard: boolean,
  target: T | undefined,
): T | undefined {
  if (!target) return undefined;
  return keyboard && !target.selection ? undefined : target;
}

/** The unsent draft kept per tab while the box is closed. Long drafts are cut, empty ones dropped. */
export const DRAFT_MAX = 8000;

export function keptDraft(text: string): string {
  return text.trim() ? text.slice(0, DRAFT_MAX) : "";
}

export function draftKey(tabId: number): string {
  return "graft-orb-draft:" + tabId;
}

export function siteKey(tabId: number): string {
  return "graft-orb-site:" + tabId;
}

export const LAST_SITE = "graft-orb-site:last";

/** The footer and line the box shows follow a run; equal bytes mean no repaint. */
export function sameFooter(current: unknown, next: unknown): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(next ?? null);
}

export function sameBoxLine(
  current: { text: string; more?: boolean; title?: string } | undefined,
  next: { text: string; more?: boolean; title?: string } | null,
): boolean {
  if (!current && !next) return true;
  if (!current || !next) return false;
  return current.text === next.text && current.more === next.more && current.title === next.title;
}
