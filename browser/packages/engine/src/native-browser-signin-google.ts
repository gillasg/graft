import { clickAt } from "./native-browser-debugger.js";
import { noteAgentClick, takeFedCmNote } from "./native-browser-fedcm.js";
import {
  bindBrowserSession,
  browserSessionOwner,
  withBrowserDebugger,
} from "./native-browser-session.js";
import { DEEP, evaluate } from "./native-browser-signin-find.js";
import { markerEvidence, SCAN_SIGNED_IN_MARKERS } from "./native-browser-signin-marker.js";

// "Continue with Google": bu.signIn() on a site whose saved sign-in method is Google (or
// bu.signInWithGoogle()) clicks the site's Google button like a person, then answers Google's side
// with the Google account this Chrome profile is already signed into: Chrome's own dialog (FedCM,
// answered in native-browser-fedcm.ts), the account chooser and the consent screen, in a popup or
// in the same tab. No password is typed or saved: Google asks for one only when the profile is not
// signed in, and then the user signs in (GOOGLE_SIGN_IN_NEEDED).

export type GoogleReason =
  "NO_GOOGLE_BUTTON" | "GOOGLE_SIGN_IN_NEEDED" | "CHOOSE_ACCOUNT" | "GOOGLE_NO_EFFECT";

export interface GoogleResult {
  signedIn: boolean;
  /** The Google account used, when Graft saw it (the chooser or Chrome's dialog named it). */
  account?: string;
  reason?: GoogleReason;
  accounts?: string[];
  detail?: string;
}

export interface Point {
  x: number;
  y: number;
}

/** What one look at Google's page found. */
export type GoogleScreen =
  | { kind: "chooser"; accounts: { email: string; x: number; y: number }[] }
  | { kind: "consent"; x: number; y: number }
  | { kind: "password" }
  | { kind: "other" };

export interface GoogleDeps {
  /** The site's Google button, in viewport pixels. */
  findButton: () => Promise<Point | undefined>;
  clickSite: (point: Point) => Promise<void>;
  /** The tab Google's page is in now (a popup, or the site's own tab), if any. */
  googleTab: () => Promise<number | undefined>;
  scanGoogle: (tabId: number) => Promise<GoogleScreen>;
  clickGoogle: (tabId: number, point: Point) => Promise<void>;
  /** The site no longer offers the Google button: the sign-in went through. */
  settled: () => Promise<boolean>;
  /** The account Chrome's own sign-in dialog picked, if it answered one. */
  fedcmAccount: () => string | undefined;
  sleep: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Signed-in markers on the site's page now (read before the click and after). */
  markers?: () => Promise<string[]>;
  /** Closes a Google popup left open by a sign-in that did not finish. */
  closeTab?: (tabId: number) => Promise<void>;
}

const POLL_MS = 700;

/** Google's chooser can render one account in two places (a row and its hidden twin): one each. */
export function uniqueAccounts<T extends { email: string }>(accounts: readonly T[]): T[] {
  const seen = new Set<string>();
  return accounts.filter((entry) => {
    const key = entry.email.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function pickAccount(
  accounts: { email: string; x: number; y: number }[],
  wanted: string | undefined,
): { email: string; x: number; y: number } | undefined {
  const want = wanted?.trim().toLowerCase();
  if (want) return accounts.find((entry) => entry.email.toLowerCase() === want);
  return accounts.length === 1 ? accounts[0] : undefined;
}

interface Progress {
  account?: string;
  clicked: Set<string>;
  /** Clicks per screen key: a Continue that did not take (the popup was still loading) is clicked again. */
  tries: Map<string, number>;
  /** Google tabs seen, so a popup left open on failure can be closed. */
  popups: Set<number>;
}

const MAX_TRIES = 3;
/** Polls to wait between two clicks on the same Continue. */
const RETRY_POLLS = 4;

/** True when this screen's button should be clicked now: the first time, then every few polls. */
function shouldClick(progress: Progress, key: string): boolean {
  const polls = progress.tries.get(key) ?? 0;
  progress.tries.set(key, polls + 1);
  if (polls === 0) {
    progress.clicked.add(key);
    return true;
  }
  return polls % RETRY_POLLS === 0 && polls / RETRY_POLLS < MAX_TRIES;
}

/** One step on Google's page; a result ends the sign-in, undefined keeps waiting. */
async function onGoogle(
  deps: GoogleDeps,
  tabId: number,
  wanted: string | undefined,
  progress: Progress,
): Promise<GoogleResult | undefined> {
  const screen = await deps.scanGoogle(tabId).catch((): GoogleScreen => ({ kind: "other" }));
  if (screen.kind === "password")
    return {
      signedIn: false,
      reason: "GOOGLE_SIGN_IN_NEEDED",
      detail: "Google asks for a password: this Chrome profile is not signed into Google",
    };
  if (screen.kind === "chooser") {
    const accounts = uniqueAccounts(screen.accounts);
    const pick = pickAccount(accounts, wanted);
    if (!pick)
      return {
        signedIn: false,
        reason: "CHOOSE_ACCOUNT",
        accounts: accounts.map((entry) => entry.email),
        detail: "Google lists several accounts: call bu.signIn({account}) with one of them",
      };
    progress.account = pick.email;
    if (shouldClick(progress, `chooser:${pick.email}`)) await tryClick(deps, tabId, pick);
  } else if (screen.kind === "consent" && shouldClick(progress, "consent")) {
    // "You're signing back in to <site>" and the consent screen both end on Continue.
    await tryClick(deps, tabId, screen);
  }
  return undefined;
}

/**
 * A click on Google's popup that fails (its tab swapped documents mid-click, so the debugger lost
 * it) is retried on a later poll; it used to end the whole sign-in with TARGET_LOST and leave the
 * popup open on "Continue".
 */
async function tryClick(deps: GoogleDeps, tabId: number, point: Point): Promise<void> {
  await deps.clickGoogle(tabId, point).catch(() => undefined);
}

export async function googleSignIn(
  deps: GoogleDeps,
  wanted: string | undefined,
): Promise<GoogleResult> {
  const button = await deps.findButton().catch(() => undefined);
  if (!button)
    return {
      signedIn: false,
      reason: "NO_GOOGLE_BUTTON",
      detail: "no Continue with Google button on this page; open the site's sign-in page first",
    };
  const before = (await deps.markers?.().catch(() => undefined)) ?? [];
  await deps.clickSite(button);
  const progress: Progress = { clicked: new Set(), tries: new Map(), popups: new Set() };
  const result = await watchGoogle(deps, wanted, progress, before);
  if (!result.signedIn) await closePopups(deps, progress);
  return result;
}

async function watchGoogle(
  deps: GoogleDeps,
  wanted: string | undefined,
  progress: Progress,
  before: string[],
): Promise<GoogleResult> {
  const deadline = Date.now() + (deps.timeoutMs ?? 45_000);
  // Twice in a row: a page between two documents briefly shows no button at all.
  let calm = 0;
  while (Date.now() < deadline) {
    await deps.sleep(POLL_MS);
    const tab = await deps.googleTab().catch(() => undefined);
    if (tab !== undefined) {
      progress.popups.add(tab);
      calm = 0;
      const stop = await onGoogle(deps, tab, wanted, progress);
      if (stop) return stop;
      continue;
    }
    calm = (await settledAfter(deps, before)) ? calm + 1 : 0;
    if (calm >= 2) {
      const account = progress.account ?? deps.fedcmAccount() ?? wanted;
      return { signedIn: true, ...(account ? { account } : {}) };
    }
  }
  return {
    signedIn: false,
    reason: "GOOGLE_NO_EFFECT",
    detail: progress.popups.size
      ? "Google's sign-in did not finish within 45 seconds"
      : "clicking Continue with Google opened nothing; check for a captcha or a blocked popup",
  };
}

/** The Google button is gone, and the page does not only show markers it had while signed out. */
async function settledAfter(deps: GoogleDeps, before: string[]): Promise<boolean> {
  if (!(await deps.settled().catch(() => false))) return false;
  if (!deps.markers) return true;
  const after = (await deps.markers().catch(() => undefined)) ?? [];
  return markerEvidence(before, after) !== "only-old-markers";
}

async function closePopups(deps: GoogleDeps, progress: Progress): Promise<void> {
  const open = await deps.googleTab().catch(() => undefined);
  if (open !== undefined) progress.popups.add(open);
  for (const id of progress.popups) await deps.closeTab?.(id).catch(() => undefined);
}

/** The site's Google sign-in button: the words, Google's own button frame, or its markup. */
export const FIND_GOOGLE_BUTTON = `(() => {
  ${DEEP}
  const shown = (el) => { const box = el.getBoundingClientRect(); const style = (el.ownerDocument.defaultView || window).getComputedStyle(el); return box.width > 8 && box.height > 8 && style.visibility !== "hidden" && style.display !== "none"; };
  const words = /^(continue|sign ?in|log ?in|sign ?up|login|register|join)( with| using| via)? google$|^google$/i;
  const label = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || el.title || "").replace(/\\s+/g, " ").trim();
  const buttons = all("button, a, [role=button], input[type=button], input[type=submit], div[tabindex]").filter(shown);
  const el = buttons.find((item) => words.test(label(item))) ||
    all('iframe[src*="accounts.google.com/gsi/button"]').find(shown) ||
    all('.g_id_signin, #googleSignIn, [data-provider="google" i], [data-testid*="google" i], [class*="google" i][role=button], a[href*="/auth/google"], a[href*="google_oauth2"]').find(shown);
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "nearest" });
  const box = el.getBoundingClientRect();
  let x = box.left + box.width / 2, y = box.top + box.height / 2;
  for (let win = el.ownerDocument.defaultView; win && win !== window && win.frameElement; win = win.parent) {
    const frame = win.frameElement.getBoundingClientRect();
    x += frame.left; y += frame.top;
  }
  return { x: Math.round(x), y: Math.round(y) };
})()`;

/** Google's own page: the account chooser, the consent screen, or a password prompt. */
export const SCAN_GOOGLE = `(() => {
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 4 && box.height > 4 && getComputedStyle(el).visibility !== "hidden"; };
  const center = (el) => { el.scrollIntoView({ block: "center" }); const box = el.getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; };
  if ([...document.querySelectorAll('input[type=password]')].some(shown)) return { kind: "password" };
  const accounts = [...document.querySelectorAll("[data-identifier], [data-email]")].filter(shown)
    .map((el) => ({ email: el.getAttribute("data-identifier") || el.getAttribute("data-email") || "", ...center(el) }))
    .filter((entry) => /@/.test(entry.email));
  if (accounts.length) return { kind: "chooser", accounts };
  const consent = [...document.querySelectorAll("button, [role=button]")].filter(shown)
    .find((el) => /^(continue|continue as .{1,80}|allow|confirm|i agree|accept)$/i.test((el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()));
  return consent ? { kind: "consent", ...center(consent) } : { kind: "other" };
})()`;

const GOOGLE_HOST = /^accounts\.google\.[a-z.]+$/;

function onGooglePage(url: string | undefined): boolean {
  try {
    return GOOGLE_HOST.test(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

async function googleTabFor(tabId: number): Promise<number | undefined> {
  const own = await chrome.tabs.get(tabId).catch(() => undefined);
  if (onGooglePage(own?.url)) return tabId;
  const popups = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const popup =
    popups.find((tab) => tab.openerTabId === tabId && onGooglePage(tab.url)) ??
    (await gisPopup(popups));
  if (popup?.id === undefined) return undefined;
  // The popup belongs to the same chat as the site's tab, so Graft may act in it.
  const owner = browserSessionOwner(tabId);
  if (owner && !browserSessionOwner(popup.id)) bindBrowserSession(popup.id, owner);
  return popup.id;
}

/** A Google Identity Services popup opened in its own popup window without an opener tab. */
async function gisPopup(tabs: chrome.tabs.Tab[]): Promise<chrome.tabs.Tab | undefined> {
  for (const tab of tabs) {
    if (tab.openerTabId !== undefined || !onGooglePage(tab.url)) continue;
    const window = await chrome.windows.get(tab.windowId).catch(() => undefined);
    if (window?.type === "popup") return tab;
  }
  return undefined;
}

function fedcmEmail(tabId: number): string | undefined {
  const note = takeFedCmNote(tabId);
  return note?.match(/only account, ([^\s]+@[^\s]+?)\.?\s/)?.[1];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const click = (tabId: number, point: Point) =>
  withBrowserDebugger(tabId, (debuggee) => clickAt(debuggee, point.x, point.y));

/** Google's own button at a point, clicked in the page: for a popup the debugger cannot hold. */
const pageClick = (point: Point) => `(() => {
  const el = document.elementFromPoint(${point.x}, ${point.y});
  const target = el && (el.closest("button, [role=button], [data-identifier], [data-email]") || el);
  if (!target) return false;
  target.click();
  return true;
})()`;

async function clickGoogleTab(tabId: number, point: Point): Promise<void> {
  try {
    await click(tabId, point);
  } catch (error) {
    if (!(await evaluate(tabId, pageClick(point)).catch(() => false))) throw error;
  }
}

/** The real tab: Google sign-in through the site's button, Chrome's dialog and Google's pages. */
export function signInWithGoogleInTab(
  tabId: number,
  wanted: string | undefined,
): Promise<GoogleResult> {
  return googleSignIn(
    {
      findButton: async () =>
        ((await evaluate(tabId, FIND_GOOGLE_BUTTON)) as Point | null) ?? undefined,
      clickSite: async (point) => {
        // A sign-in dialog Chrome opens next is one the agent asked for.
        noteAgentClick(tabId);
        await click(tabId, point);
      },
      googleTab: () => googleTabFor(tabId),
      scanGoogle: async (id) =>
        ((await evaluate(id, SCAN_GOOGLE)) as GoogleScreen) ?? { kind: "other" },
      clickGoogle: clickGoogleTab,
      settled: async () =>
        (await chrome.tabs.get(tabId)).status === "complete" &&
        !(await evaluate(tabId, FIND_GOOGLE_BUTTON)),
      fedcmAccount: () => fedcmEmail(tabId),
      sleep,
      markers: async () =>
        ((await evaluate(tabId, SCAN_SIGNED_IN_MARKERS)) as string[] | null) ?? [],
      closeTab: async (id) => {
        if (id !== tabId) await chrome.tabs.remove(id);
      },
    },
    wanted,
  );
}
