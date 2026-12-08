import type { BrowserStep } from "@browserkit/protocol";
import {
  BrowserActionError,
  browserErrorContext,
  browserErrorDetail,
  errorCode,
} from "./native-browser-common.js";
import { currentInventoryTabs } from "./native-inventory-client.js";

// TARGET_LOST and STALE_REF are the errors an agent sees most when a user closes or moves a tab.
// Name the tab, its URL and the step so the next attempt can use a live one. ELEMENT_OBSCURED is
// the covered-element failure TARGET_BLOCKED used to be; it keeps the same tab and step context.
const TAB_ERRORS = new Set([
  "TARGET_LOST",
  "STALE_REF",
  "TARGET_NOT_FOUND",
  "TARGET_BLOCKED",
  "ELEMENT_OBSCURED",
]);

export async function stepFailure(step: BrowserStep, error: unknown): Promise<unknown> {
  const code = errorCode(error);
  if (!TAB_ERRORS.has(code)) return error;
  const target = "target" in step ? step.target : undefined;
  const tabId = target?.tabId;
  const tab = tabId === undefined ? undefined : await chrome.tabs.get(tabId).catch(() => undefined);
  const url =
    tab?.url ??
    (target ? currentInventoryTabs().find((item) => item.target.tabId === tabId)?.url : undefined);
  const blocked = code === "TARGET_LOST" ? extensionBlock(url) : undefined;
  if (blocked) return blocked;
  const detail =
    browserErrorDetail(error) || (error instanceof Error ? error.message : String(error));
  const where = tabId === undefined ? "" : ` tab ${tabId}${url ? ` (${url})` : ""}`;
  const action = ` while the agent tried ${step.op}`;
  const fix =
    code === "STALE_REF"
      ? "; call bu.state() again for fresh ids"
      : code === "TARGET_LOST"
        ? "; the tab was closed or moved: find it with browser.tabs() and take it back with browser.attachTab(id), or open the page again with browser.openTab(url) (there is no browser.attach)"
        : "";
  const base = detail.startsWith(code) ? detail : `${code}: ${detail}`;
  const text = `${base}${where}${action}${fix}`;
  const recovery = browserErrorContext(error);
  if (!recovery) return new Error(text);
  const rest = text.startsWith(code) ? text.slice(code.length).replace(/^:\s*/, "") : text;
  return new BrowserActionError(code, rest, recovery);
}

/**
 * A tab that shows another extension's page (a content blocker's "blocked" interstitial, say) is
 * not lost: that extension stopped the navigation. Say which one and what it blocked, so the
 * agent asks the user to allow the site instead of retrying.
 */
function extensionBlock(url: string | undefined): Error | undefined {
  const match = /^chrome-extension:\/\/([a-p]{32})\/([^#?]*)(?:[?#](.*))?$/.exec(url ?? "");
  if (!match || match[1] === chrome.runtime.id) return undefined;
  const rest = decodeURIComponent(match[3] ?? "");
  const blockedUrl = /https?:\/\/\S+/.exec(rest)?.[0];
  return new Error(
    `EXTENSION_BLOCKED: the browser extension ${match[1]} replaced the page with its own (${match[2]})` +
      (blockedUrl ? ` and blocked ${blockedUrl}` : "") +
      "; ask the user to allow this site in that extension (a content blocker, usually), then retry once",
  );
}
