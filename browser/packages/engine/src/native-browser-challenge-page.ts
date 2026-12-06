import { evalIsolated } from "./cdp/isolated-world.js";
import { humanOn, noteChallengeSeen } from "./native-browser-human-input.js";
import { portalHooks } from "./portal-hooks.js";

// A bot-check interstitial (Cloudflare's "Just a moment...", its cf-challenge form) is quiet on
// the network while its script works out the challenge, then reloads into the real page. A sleep
// that ends when the page goes quiet would end in the middle of that check, so while the page is
// one of these the settle step does not report the page as settled.
//
// The same probe names the bot defense a page runs (Cloudflare Turnstile, Akamai Bot Manager, AWS
// WAF, Kasada, DataDome, PerimeterX/HUMAN, hCaptcha/reCAPTCHA, behavioral fingerprinting). Any of
// them switches the tab to human-paced pointer and keys before the agent's next click or key, so
// the curved pointer, overshoot and keystroke timing are on whenever a protected page is driven.
// The probe runs in an isolated world: it reads the DOM (titles, script and frame sources, inline
// script text, cookie names) and never a page global, which an isolated world cannot see anyway.

/** Runs in the page: `{ challenge, vendors }`. Exported for tests. */
export const CHALLENGE_PROBE_EXPRESSION = `(() => {
  const title = String(document.title || "").trim();
  const q = (selector) => { try { return !!document.querySelector(selector); } catch (e) { return false; } };
  const list = (selector) => { try { return [...document.querySelectorAll(selector)]; } catch (e) { return []; } };
  const srcs = list("script[src], iframe[src]").slice(0, 400).map((n) => String(n.getAttribute("src") || "")).join(" ");
  const inline = list("script:not([src])").slice(0, 200).map((n) => String(n.textContent || "").slice(0, 20000)).join(" ");
  let cookies = "";
  try { cookies = String(document.cookie || ""); } catch (e) {}
  const text = document.body ? String(document.body.innerText || "").slice(0, 4000) : "";
  const all = srcs + " " + inline;
  // An interstitial says so in its body as well as its title (and often only in its body): a short
  // page carrying one of these lines is a check in progress, not a site whose sleep can be cut.
  const waiting = text.length < 1200 && /checking your browser|verify you are human|just a moment|enable javascript and cookies to continue|ddos protection by|please wait while we (check|verify)|attention required/i.test(text);
  const vendors = [];
  const add = (name, hit) => { if (hit && !vendors.includes(name)) vendors.push(name); };
  add("cloudflare", /challenges\\.cloudflare\\.com|\\/cdn-cgi\\/challenge-platform\\/|_cf_chl_opt|cf-turnstile|turnstile\\/v0/i.test(all) || q(".cf-turnstile, #challenge-form, #cf-challenge-running, .cf-browser-verification, #challenge-running, #cf-wrapper #challenge-stage") || /(^|;\\s*)(cf_clearance|cf_chl_\\w*)=/.test(cookies));
  add("akamai", /\\/akam\\/\\d+\\/|\\b_abck\\b|bmak\\.|akamai-bm/i.test(all) || /(^|;\\s*)(_abck|bm_sz|ak_bmsc|bm_sv)=/.test(cookies) || q("#sec-if-cpt-container, #sec-cpt-if") || (/^access denied$/i.test(title) && /Reference #\\d/.test(text)));
  add("aws-waf", /token\\.awswaf\\.com|captcha\\.awswaf\\.com|\\.awswaf\\.com|AwsWafIntegration|AwsWafCaptcha/i.test(all) || /(^|;\\s*)aws-waf-token=/.test(cookies) || q("awswaf-captcha, #captcha-container [class*=amzn-captcha]"));
  add("kasada", /\\/ips\\.js(\\?|$|\\s)|\\bKPSDK\\b|x-kpsdk/i.test(all) || /(^|;\\s*)(KP_UIDz(-ssn)?|x-kpsdk-\\w+)=/i.test(cookies));
  add("datadome", /captcha-delivery\\.com|js\\.datadome\\.co|ct\\.captcha-delivery|\\bddjskey\\b|\\bdd=\\{/i.test(all) || /(^|;\\s*)datadome=/i.test(cookies));
  add("perimeterx", /perimeterx\\.net|px-cdn\\.net|px-cloud\\.net|px-client\\.net|_pxAppId|\\/captcha\\/captcha\\.js/i.test(all) || q("#px-captcha, [id^=px-captcha]") || /(^|;\\s*)_px(3|2|hd|vid|cvid)?=/.test(cookies));
  add("captcha", /hcaptcha\\.com|recaptcha\\/(api|enterprise)|google\\.com\\/recaptcha|arkoselabs\\.com|funcaptcha|geetest/i.test(srcs) || q(".h-captcha, .g-recaptcha, #arkose, [data-sitekey]"));
  add("behavioral", /fpjs\\.io|fingerprintjs|\\/fp\\.min\\.js|creepjs|incolumitas|botd(\\.min)?\\.js|sardine\\.ai|forter\\.com|siftscience|sift\\.com\\/s\\.js|shieldsquare|radwarebotmanager|imperva|incapsula|_Incapsula_Resource|reese84/i.test(all) || /(^|;\\s*)(incap_ses_\\w+|visid_incap_\\w+|reese84)=/.test(cookies));
  const challenge = /^(just a moment|attention required|checking your browser|please wait|one moment, please|ddos-guard|pardon our interruption|access to this page has been denied|human verification|verify you are human|are you a robot)/i.test(title) ||
    q("#challenge-form, #cf-challenge-running, .cf-browser-verification, #challenge-running, #cf-wrapper #challenge-stage, script[src*='/cdn-cgi/challenge-platform/'], #px-captcha, #sec-if-cpt-container, awswaf-captcha, iframe[src*='captcha-delivery.com']") ||
    waiting;
  return { challenge, vendors };
})()`;

/** Kept for callers and tests that only ask "is this an interstitial". */
export const CHALLENGE_PAGE_EXPRESSION = `(${CHALLENGE_PROBE_EXPRESSION}).challenge`;

export interface ChallengeProbe {
  challenge: boolean;
  vendors: string[];
}

/** What the probe sees on the tab; `{challenge: false, vendors: []}` when it cannot tell. */
export async function probeChallenge(debuggee: chrome.debugger.Debuggee): Promise<ChallengeProbe> {
  const result = (await evalIsolated(
    debuggee,
    { expression: CHALLENGE_PROBE_EXPRESSION, returnByValue: true, silent: true },
    { label: "challengePage", ms: 1_000 },
  ).catch(() => undefined)) as { result?: { value?: Partial<ChallengeProbe> } } | undefined;
  const value = result?.result?.value;
  const vendors = Array.isArray(value?.vendors) ? value.vendors.map(String) : [];
  const probe = { challenge: value?.challenge === true, vendors };
  if (probe.challenge || vendors.length) {
    noteChallengeSeen(debuggee.tabId);
    portalHooks.emitChallengeDetected({
      ...(debuggee.tabId !== undefined ? { tabId: debuggee.tabId } : {}),
      vendors,
      challenge: probe.challenge,
      source: "page",
    });
  }
  return probe;
}

/** Whether the tab shows a bot-check interstitial; false when it cannot tell. Arms human input. */
export async function onChallengePage(debuggee: chrome.debugger.Debuggee): Promise<boolean> {
  return (await probeChallenge(debuggee)).challenge;
}

// One probe per tab every few seconds at most: a click loop on a plain page pays for it once.
const PROBE_EVERY_MS = 4_000;
const lastProbe = new Map<number, number>();

/**
 * Before a click, key or fill: when the tab is not yet human-paced, look once for a bot wall or
 * vendor and arm human-like input if one is there. Never throws and never blocks the action.
 */
export async function armIfProtected(debuggee: chrome.debugger.Debuggee): Promise<void> {
  const tabId = debuggee.tabId;
  if (tabId === undefined || humanOn(tabId)) return;
  const now = Date.now();
  if (now - (lastProbe.get(tabId) ?? 0) < PROBE_EVERY_MS) return;
  lastProbe.set(tabId, now);
  await probeChallenge(debuggee).catch(() => undefined);
}

/** Test hook: forget the probe throttle. */
export function resetChallengeProbe(): void {
  lastProbe.clear();
}
