import { clickAt } from "./native-browser-debugger.js";
import { withBrowserDebugger } from "./native-browser-session.js";
import { DEEP, evaluate } from "./native-browser-signin-find.js";

// One human-like click on a one-touch check that holds a sign-in back: a Cloudflare Turnstile
// widget or a reCAPTCHA "I'm not a robot" checkbox. bu.signIn() tries it once, waits briefly for
// the check to clear, and submits again. It never touches a puzzle (image grid, slider, audio,
// Arkose) or hCaptcha, whose checkbox nearly always opens an image puzzle: those go to the user.

export interface OneTouchWidget {
  kind: "turnstile" | "recaptcha";
  x: number;
  y: number;
}

export type OneTouchScan = OneTouchWidget | { kind: "puzzle" } | { kind: "none" };

/** Where the one-touch checkbox is in the viewport, or why there is none to click. */
export const FIND_ONE_TOUCH = `(() => {
  ${DEEP}
  const shown = (el) => {
    const box = el.getBoundingClientRect();
    const style = (el.ownerDocument.defaultView || window).getComputedStyle(el);
    return box.width > 20 && box.height > 20 && style.visibility !== "hidden" && style.display !== "none";
  };
  const puzzle = all('iframe[src*="recaptcha"][src*="bframe"], iframe[src*="arkoselabs"], iframe[src*="funcaptcha"], iframe[src*="hcaptcha"], .h-captcha').some(shown);
  if (puzzle) return { kind: "puzzle" };
  const pick = (kind, el) => {
    el.scrollIntoView({ block: "center", inline: "nearest" });
    const box = el.getBoundingClientRect();
    // The checkbox sits at the widget's left edge, centred top to bottom.
    return { kind, x: Math.round(box.left + Math.min(30, box.width / 2)), y: Math.round(box.top + Math.min(box.height / 2, 39)) };
  };
  const turnstile = all('iframe[src*="challenges.cloudflare.com"]').find(shown) ||
    all('.cf-turnstile, [data-sitekey][class*="turnstile" i]').find(shown) ||
    all('[name="cf-turnstile-response"]').map((el) => el.parentElement).find((el) => el && shown(el));
  const token = (name) => all('[name="' + name + '"]').some((el) => el.value);
  if (turnstile && !token("cf-turnstile-response")) return pick("turnstile", turnstile);
  // An invisible reCAPTCHA's anchor is its corner badge: nothing to tick there.
  const anchor = all('iframe[src*="recaptcha"][src*="anchor"]').find((el) => shown(el) && !/[?&]size=invisible\b/.test(el.src));
  if (anchor && !token("g-recaptcha-response")) return pick("recaptcha", anchor);
  return { kind: "none" };
})()`;

/** Whether the check let the form through: a token was issued, or a puzzle took over. */
export const CHECK_STATE = `(() => {
  ${DEEP}
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 20 && box.height > 20; };
  if (all('iframe[src*="recaptcha"][src*="bframe"], iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]').some(shown)) return "puzzle";
  const tokens = all('[name="cf-turnstile-response"], [name="g-recaptcha-response"]');
  if (tokens.some((el) => el.value)) return "passed";
  // Turnstile draws its checkbox in a closed shadow root: its iframe cannot be found, only the
  // empty answer field it fills once the check clears (AniList read "passed" while "Verifying...").
  if (all('[name="cf-turnstile-response"]').length) return "waiting";
  const widgets = all('iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"][src*="anchor"], .cf-turnstile').filter((el) => shown(el) && !/[?&]size=invisible\b/.test(el.src || ""));
  return widgets.length ? "waiting" : "passed";
})()`;

export type OneTouchOutcome = "passed" | "puzzle" | "waiting" | "none";

export interface OneTouchDeps {
  scan: () => Promise<OneTouchScan | undefined>;
  click: (x: number, y: number) => Promise<void>;
  state: () => Promise<string | undefined>;
  sleep: (ms: number) => Promise<void>;
  waitMs?: number;
}

/**
 * Exactly one click on a one-touch check, then a short wait for it to clear. "none" means
 * nothing one-touch was there (or it was a puzzle) and nothing was clicked.
 */
export async function clickOneTouchOnce(deps: OneTouchDeps): Promise<OneTouchOutcome> {
  const found = await deps.scan().catch(() => undefined);
  if (!found || found.kind === "none") return "none";
  if (found.kind === "puzzle") return "puzzle";
  await deps.click(found.x, found.y);
  const deadline = Date.now() + (deps.waitMs ?? 8_000);
  let last: string | undefined = "waiting";
  while (Date.now() < deadline) {
    await deps.sleep(500);
    last = await deps.state().catch(() => undefined);
    if (last === "passed" || last === "puzzle") return last;
  }
  return "waiting";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The real tab: the widget is found in the page and clicked with the human-like pointer. */
export function clickOneTouchInTab(tabId: number): Promise<OneTouchOutcome> {
  return clickOneTouchOnce({
    scan: async () => (await evaluate(tabId, FIND_ONE_TOUCH)) as OneTouchScan | undefined,
    click: (x, y) => withBrowserDebugger(tabId, (debuggee) => clickAt(debuggee, x, y)),
    state: () => checkStateInTab(tabId),
    sleep,
  });
}

/**
 * Before a submit on a page with a check: give a check still verifying (Turnstile's managed mode
 * clears on its own) a few seconds to issue its token, so the form is not sent without one.
 */
export async function waitForCheck(
  state: () => Promise<string | undefined>,
  waitMs = 10_000,
  pause: (ms: number) => Promise<void> = sleep,
): Promise<string | undefined> {
  const deadline = Date.now() + waitMs;
  let last = await state().catch(() => undefined);
  while (last === "waiting" && Date.now() < deadline) {
    await pause(500);
    last = await state().catch(() => undefined);
  }
  return last;
}

/** The real tab's check state ("passed", "waiting" or "puzzle"). */
export async function checkStateInTab(tabId: number): Promise<string | undefined> {
  return String(await evaluate(tabId, CHECK_STATE));
}

/** Whether a one-touch check (not a puzzle) is on the page right now, waiting for its click. */
export async function oneTouchShown(tabId: number): Promise<boolean> {
  const found = (await evaluate(tabId, FIND_ONE_TOUCH).catch(() => undefined)) as
    OneTouchScan | undefined;
  return found?.kind === "turnstile" || found?.kind === "recaptcha";
}
