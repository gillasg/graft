import { BrowserActionError } from "./native-browser-common.js";
import { rememberSecrets } from "./native-browser-secrets.js";
import { isProtectedText, resolveFillValue } from "./handoff-protected.js";

/** A protected answer's handle text becomes its value here, once, on its own origin and field. */
export async function liveFillValue(tabId: number, value: string, field: unknown): Promise<string> {
  if (!isProtectedText(value)) return value;
  const url = (await chrome.tabs.get(tabId).catch(() => undefined))?.url ?? "";
  let secret: string;
  try {
    secret = resolveFillValue(value, { url, field });
  } catch (error) {
    throw new BrowserActionError(
      "INVALID_TARGET",
      `refused to fill a protected answer: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  rememberSecrets([secret]);
  return secret;
}
