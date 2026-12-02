import { noteRestriction } from "../restriction-notice.js";
import type { Transport } from "./transports.js";

// Which transport makes a read. When a browser is connected, every call goes out from the
// site's own tab: the site sees the user's real browser (its TLS, headers, cookies and
// Sec-Fetch-* values), never a script. Direct runs only with no browser, or when asked for.

export interface TransportChoice {
  mode: "auto" | "page" | "direct";
  page: Transport;
  direct: Transport;
  /** A header recorded sealed or redacted: only real in the page. */
  pageHeaders: boolean;
  /** A tripped breaker runs the call in the live page. */
  paused: boolean;
  /** The site whose breaker is tripped, for the notice. */
  site?: string;
  needsBrowser: () => Promise<boolean>;
  preferred: () => Promise<"page" | "direct" | undefined>;
}

/** The transport a read starts on. */
export async function chooseTransport(choice: TransportChoice): Promise<Transport> {
  if (choice.mode === "page") return choice.page;
  if (choice.mode === "direct") return choice.direct;
  if (choice.paused) notePageFallback(choice);
  if (await browserConnected(choice.page)) return choice.page;
  if (choice.pageHeaders || choice.paused) return choice.page;
  if (await choice.needsBrowser()) return choice.page;
  // The remembered preference only ever says page (see rememberedTransport).
  return (await choice.preferred()) === "page" ? choice.page : choice.direct;
}

/** #1: the API is paused, so this call goes through the live page; say why and how to unpause. */
function notePageFallback(choice: TransportChoice): void {
  if (!choice.site) return;
  noteRestriction(choice.site, {
    code: "API_PAGE_FALLBACK",
    restriction: "api-fallback",
    reason: "the 24-hour API pause is in force",
    overridable: true,
    howToOverride: `site_mapper({action:"restrictions",site:${JSON.stringify(choice.site)},restrictions:{unpauseApi:true}}) or browserkit restrictions ${choice.site} --unpause-api`,
    plainEnglish: `Direct API calls to ${choice.site} are paused after a bot check, so I'm using the live page for this one. Tell me to unpause the API and I'll switch back.`,
  });
}

/** True when the page transport has a browser to call from. */
export async function browserConnected(page: Transport): Promise<boolean> {
  try {
    return (await page.connected?.()) === true;
  } catch {
    return false;
  }
}

/** What may be remembered: a call may move an operation to the page, never back to direct. */
export function rememberedTransport(name: "page" | "direct"): "page" | undefined {
  return name === "page" ? "page" : undefined;
}
