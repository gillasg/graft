// Child tabs a flow opens on purpose: a window.open sign-in popup, an OAuth consent window, or a
// payment/checkout tab. Graft binds the flow to the child while it is up and gives the parent back
// when the child closes or lands back on the parent's own site. The selection rules are pure so
// they can be tested without a browser: which child a flow follows, and when it has come home.

export type ChildKind = "auth" | "checkout" | "same-site";

export interface ChildTab {
  tabId: number;
  url: string;
  /** When the child was seen; the newest wins within a kind. */
  seenAt?: number;
}

const AUTH_HOSTS =
  /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|github\.com|gitlab\.com|facebook\.com|auth0\.com|okta\.com|onelogin\.com|duosecurity\.com|pingidentity\.com|sso\.|accounts\.|signin\.)/i;
const CHECKOUT_HOSTS =
  /(^|\.)(checkout\.stripe\.com|pay\.stripe\.com|js\.stripe\.com|checkout\.razorpay\.com|secure\.paypal\.com|paypal\.com|payments\.amazon\.com|buy\.stripe\.com|checkout\.shopify\.com)/i;
const AUTH_PATH = /\/(oauth|authorize|consent|signin|sign-in|login|sso|auth)(\/|\?|$)/i;
const CHECKOUT_PATH = /\/(checkout|payment|pay|billing|order)(\/|\?|$)/i;

/** The site two hosts share, treating co.uk-style suffixes as one site. */
export function siteOfHost(host: string): string {
  const parts = host
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".");
  const suffix =
    parts.length >= 3 &&
    parts.at(-1)?.length === 2 &&
    /^(co|com|org|net|ac|gov|edu)$/.test(parts.at(-2) ?? "")
      ? 2
      : 1;
  return parts.slice(-(suffix + 1)).join(".");
}

export function hostOfUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return undefined;
    return parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** What a child tab is for: an auth popup, a checkout tab, or another page of the parent's site. */
export function childKind(childUrl: string, parentUrl: string): ChildKind | undefined {
  const host = hostOfUrl(childUrl);
  if (!host) return undefined;
  const path = (() => {
    try {
      return new URL(childUrl).pathname;
    } catch {
      return "";
    }
  })();
  if (
    AUTH_HOSTS.test(host) ||
    AUTH_PATH.test(path) ||
    /[?&](client_id|redirect_uri|response_type)=/i.test(childUrl)
  )
    return "auth";
  if (CHECKOUT_HOSTS.test(host) || CHECKOUT_PATH.test(path)) return "checkout";
  const parent = hostOfUrl(parentUrl);
  if (parent && siteOfHost(parent) === siteOfHost(host)) return "same-site";
  return undefined;
}

/** Whether a child tab is worth following: a deliberate popup, not an ad or a blank window. */
export function isFollowable(childUrl: string, parentUrl: string): boolean {
  if (/^(about:blank|chrome|edge|brave|vivaldi|opera):/i.test(childUrl)) return false;
  if (!/^https?:/i.test(childUrl)) return false;
  return childKind(childUrl, parentUrl) !== undefined;
}

/**
 * The child a flow follows: an auth popup first (the flow cannot finish without it), then a
 * checkout tab, then another page of the same site; newest first within a kind.
 */
export function pickChildTab(
  children: readonly ChildTab[],
  parentUrl: string,
): ChildTab | undefined {
  const rank: Record<ChildKind, number> = { auth: 0, checkout: 1, "same-site": 2 };
  return children
    .flatMap((child) => {
      const kind = childKind(child.url, parentUrl);
      if (!kind || !isFollowable(child.url, parentUrl)) return [];
      return [{ child, kind, at: child.seenAt ?? 0 }];
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at)[0]?.child;
}

/** A child that has come back to the parent's own site: its flow is done and the parent is home. */
export function returnsToParent(childUrl: string, parentUrl: string): boolean {
  const kind = childKind(childUrl, parentUrl);
  return kind === "same-site";
}

export type FocusTarget = "parent" | "none";

/**
 * Where focus goes when the followed child closes: back to the parent when the flow lived there
 * and the parent still exists and is not already in front.
 */
export function focusAfterClose(input: {
  closedTabId: number;
  parentTabId: number | undefined;
  followedChildId: number | undefined;
  activeTabId: number | undefined;
}): FocusTarget {
  if (input.followedChildId !== input.closedTabId) return "none";
  if (input.parentTabId === undefined) return "none";
  if (input.activeTabId === input.parentTabId) return "none";
  return "parent";
}
