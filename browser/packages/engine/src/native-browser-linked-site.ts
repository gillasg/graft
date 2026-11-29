import { onEngineInstall } from "./native-engine-install.js";
import { SessionMap } from "./native-session-map.js";

// A site that signs in through another one (IMDb through Amazon) sends the tab to that site's
// sign-up or sign-in page, which names the first site as where to go back. A login made there is
// saved for its own host and linked to the first, so bu.signIn() on the first finds it. Both
// pieces of evidence are needed: the tab really came from that site, and the page's own address
// sends it back there. Any other host still gets nothing.

const current = new SessionMap<string>("graft-tab-site");
const previous = new SessionMap<string>("graft-tab-previous-site");

function siteOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return parsed.hostname.toLowerCase().replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}

/** Records a top-frame commit: the site the tab was on before, when the site changed. */
export function noteTabSite(tabId: number, url: string): void {
  const site = siteOf(url);
  if (!site) return;
  const last = current.get(tabId);
  if (last && last !== site) previous.set(tabId, last);
  current.set(tabId, site);
}

/** The text a page's address carries: its query, decoded, and base64 state values decoded. */
function addressText(url: URL): string {
  const parts: string[] = [];
  for (const value of url.searchParams.values()) {
    parts.push(value);
    if (/^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(value)) {
      try {
        parts.push(atob(value.replace(/-/g, "+").replace(/_/g, "/")));
      } catch {
        // Not base64: the plain value is enough.
      }
    }
  }
  return parts.join(" ").toLowerCase();
}

/**
 * The site this page signs in for: the tab came from `from`, and the page's address names that
 * site as an address to go back to (https://www.imdb.com/..., not just the word).
 */
export function linkedSiteFor(url: string, from: string | undefined): string | undefined {
  const site = siteOf(url);
  if (!site || !from || from === site) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const text = addressText(parsed);
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const back = new RegExp(`https?:\\/\\/(?:www\\.)?${escaped}(?:[/:?#"\\s]|$)`);
  return back.test(text) ? from : undefined;
}

/** The linked site for a login made in this tab on this page, if there is one. */
export function linkedSiteOf(tabId: number, url: string): string | undefined {
  return linkedSiteFor(url, previous.get(tabId));
}

onEngineInstall(() => {
  chrome.webNavigation?.onCommitted.addListener((event) => {
    if (event.frameId === 0) noteTabSite(event.tabId, event.url);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    current.delete(tabId);
    previous.delete(tabId);
  });
});
