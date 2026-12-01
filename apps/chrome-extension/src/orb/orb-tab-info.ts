import type { OrbTab } from "./orb-view.js";

/** Only web pages can be read as context. */
export function describeTab(tab: chrome.tabs.Tab): OrbTab | undefined {
  if (tab.id === undefined || !tab.url || !/^https?:/.test(tab.url)) return undefined;
  let host: string;
  try {
    host = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
  return {
    tabId: tab.id,
    title: tab.title ?? host,
    host,
    ...(tab.favIconUrl ? { favIconUrl: tab.favIconUrl } : {}),
  };
}
