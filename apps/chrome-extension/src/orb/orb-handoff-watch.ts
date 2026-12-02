import type { OrbVisualState } from "./orb-messages.js";

// The engine's hand-off card (native-browser-ask.ts) and the cursor box are two surfaces drawn by
// two layers. While the card asks the user for something, the box's Working pill beside it said
// the opposite ("Working · 210s"). The card's host carries an opaque marker on <html>; this layer
// watches for it and steps aside, then comes back the moment the card goes (I'm done or Skip).

/** The marker the engine puts on the hand-off card's host. It is a child of <html>. */
export const HANDOFF_ASK_SELECTOR = '[data-v-7f3a2c1e="ask"]';

/** True while the hand-off card is up and the run would otherwise show its own surface beside it. */
export function handoffHidesRun(state: OrbVisualState, askOnPage: boolean): boolean {
  return askOnPage && state !== "listening";
}

/** A hand-off is showing on this tab: the page's own card, or this box asking in the same frame. */
export function handoffShowing(input: { boxHandoff: boolean; askOnPage: boolean }): boolean {
  return input.boxHandoff || input.askOnPage;
}

/** Calls `onChange` with whether the card is on the page now and every time that changes. */
export function watchHandoffAsk(doc: Document, onChange: (askOnPage: boolean) => void): () => void {
  let last: boolean | undefined;
  const check = () => {
    const now = doc.querySelector(HANDOFF_ASK_SELECTOR) !== null;
    if (now === last) return;
    last = now;
    onChange(now);
  };
  // Only <html>'s own children: the card is appended there, so no subtree work on busy pages.
  const observer = new MutationObserver(check);
  if (doc.documentElement) observer.observe(doc.documentElement, { childList: true });
  check();
  return () => observer.disconnect();
}
