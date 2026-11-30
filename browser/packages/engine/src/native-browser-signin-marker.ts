import { DEEP } from "./native-browser-signin-find.js";

// What on a page says "signed in": a sign-out control, an account or profile menu, an avatar.
// Such a marker only proves a sign-in when it was not already on the signed-out page: many sites
// show an "Account" link or a generic avatar to everyone, and counting that read a failed sign-in
// as done. The markers are read once before the sign-in and once after; only new ones count.

/** Short keys for the signed-in markers on the page now, e.g. "signout", "avatar". */
export const SCAN_SIGNED_IN_MARKERS = `(() => {
  ${DEEP}
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
  const label = (el) => (el.innerText || el.getAttribute("aria-label") || el.title || el.alt || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const found = new Set();
  for (const el of all("a, button, [role=button], [role=menuitem]").filter(shown)) {
    const text = label(el);
    if (/^(sign|log) ?out$/i.test(text)) found.add("signout");
    if (/^(your |my )?(account|profile)( menu| settings)?$/i.test(text)) found.add("account:" + text.toLowerCase());
  }
  if (all('img[alt*="avatar" i], img[class*="avatar" i], [data-testid*="avatar" i], [aria-label*="avatar" i]').some(shown)) found.add("avatar");
  if (all('a[href*="logout" i], a[href*="signout" i], form[action*="logout" i]').length) found.add("signout-link");
  return [...found].sort();
})()`;

/** Markers present after the sign-in that the signed-out page did not have. */
export function newMarkers(before: readonly string[], after: readonly string[]): string[] {
  const old = new Set(before);
  return after.filter((marker) => !old.has(marker));
}

export type MarkerEvidence = "new-marker" | "only-old-markers" | "no-markers";

/**
 * Whether the page's markers back a sign-in: a new marker does, no marker at all says nothing
 * (other signals decide), and markers that were all there before sign-in prove nothing.
 */
export function markerEvidence(
  before: readonly string[],
  after: readonly string[],
): MarkerEvidence {
  if (newMarkers(before, after).length) return "new-marker";
  return after.length ? "only-old-markers" : "no-markers";
}
