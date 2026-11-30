import { siteOf } from "./orb/orb-box-rules.js";

// The side panel's `@ site` chip belongs to the page it was taken from. When the window's active
// tab moves to another site, the chip goes, so a question about the new site never carries the old.

/** A context chip from `contextUrl` no longer fits the page now at `activeUrl`. */
export function contextOffSite(
  contextUrl: string | undefined,
  activeUrl: string | undefined,
): boolean {
  const from = siteOf(contextUrl);
  const now = siteOf(activeUrl);
  return Boolean(from) && Boolean(now) && from !== now;
}

export function watchContextSite(current: () => string | undefined, drop: () => void): void {
  const check = (url: string | undefined) => {
    if (contextOffSite(current(), url)) drop();
  };
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void chrome.tabs.get(tabId).then(
      (tab) => check(tab.url),
      () => undefined,
    );
  });
  chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (change.url && tab.active) check(change.url);
  });
}
