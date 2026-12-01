// A new tab whose first navigation never left about:blank (the load was lost while the debugger
// attached to the fresh tab) was handed back blank, so an immediate read or evaluate on it failed
// with TARGET_LOST. The navigation is sent again once, through Chrome itself, and the open waits
// for the real page before it returns.

const BLANK_WAIT_MS = 15_000;
const POLL_MS = 200;

/** Whether an open's failure says the tab never left the blank page it was created on. */
export function stuckOnBlank(reason: string | undefined): boolean {
  return typeof reason === "string" && /still showing about:blank/.test(reason);
}

/** Whether a tab has left about:blank and finished loading its document. */
export function loadedAway(tab: {
  url?: string | undefined;
  status?: string | undefined;
}): boolean {
  const url = tab.url ?? "";
  return Boolean(url) && url !== "about:blank" && tab.status === "complete";
}

/**
 * Sends the navigation again and waits for it to land; undefined when it did, else the original
 * reason, so a page that truly will not load is still reported as failed.
 */
export async function retryBlankOpen(
  tabId: number,
  url: string,
  reason: string | undefined,
  waitMs = BLANK_WAIT_MS,
): Promise<string | undefined> {
  if (!stuckOnBlank(reason)) return reason;
  const updated = await chrome.tabs.update(tabId, { url }).catch(() => undefined);
  if (!updated) return reason;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab) return reason;
    if (loadedAway(tab)) return undefined;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return reason;
}
