import { BrowserActionError } from "./native-browser-common.js";

// Another extension's popup on top of a tab, or another debugger already holding it, makes
// chrome.debugger.attach fail on renew. That tab is still the agent's: it is marked and the next
// step tries again, instead of dropping it from the agent's set.

const BLOCKED =
  /Cannot access a chrome-extension:\/\/ URL of different extension|Another debugger is already attached/i;

export const BLOCKED_NOTE = "blocked by another extension";

const blocked = new Map<number, string>();

/** True for an attach failure caused by another extension, which clears up on its own. */
export function blockedByExtension(error: unknown): boolean {
  return BLOCKED.test(String(error instanceof Error ? error.message : error));
}

export type AttachBlockKind = "extension-frame" | "debugger";

/**
 * Which of the two blocks stopped the attach. A password manager (Proton Pass, 1Password,
 * Bitwarden, ...) injecting a chrome-extension:// frame is an extension-frame block: Chrome
 * refuses the tab while that frame is in it, which reads nothing like a debugger being
 * attached, and the fix (close the manager's menu, or opt in to passwordManagerAutofill so
 * Graft leaves it in place) is different from closing DevTools. Cause text already labelled
 * "Another debugger is already attached: ..." by an inner retry keeps its cause here, so a
 * frame block wrapped in that label is still named as one.
 */
export function attachBlockKind(error: unknown): AttachBlockKind | undefined {
  const text = String(error instanceof Error ? error.message : error);
  if (/chrome-extension:\/\//i.test(text)) return "extension-frame";
  if (/another debugger is already attached/i.test(text)) return "debugger";
  return undefined;
}

/** What to do about an attach block, in the words the step failure carries. */
export function attachBlockHint(kind: AttachBlockKind): string {
  return kind === "extension-frame"
    ? "a password manager menu (Proton Pass, 1Password, Bitwarden or another extension) put a chrome-extension:// frame on this tab, and Chrome will not let Graft drive the tab through it; close that menu and the next step retries. To sign in with your own manager instead, turn on passwordManagerAutofill (graft settings set passwordManagerAutofill=true) so Graft leaves its menu in place and clicks its first suggestion"
    : "another debugger (for example DevTools) is already attached to this tab; close it and the next step retries";
}

/** Why the debugger is off this tab right now, for the tab list. */
export function debuggerBlocked(tabId: number): string | undefined {
  return blocked.get(tabId);
}

export function forgetDebuggerBlock(tabId: number): void {
  blocked.delete(tabId);
}

/**
 * Runs an attach. A block by another extension marks the tab and fails this step with a
 * retryable DEBUGGER_DETACHED; the tab stays owned and the next step (or tabs.onUpdated) retries.
 */
export async function renewAttach(tabId: number, attach: () => Promise<unknown>): Promise<void> {
  try {
    await attach();
    blocked.delete(tabId);
  } catch (error) {
    if (!blockedByExtension(error)) throw error;
    blocked.set(tabId, BLOCKED_NOTE);
    throw new BrowserActionError(
      "DEBUGGER_DETACHED",
      `Tab ${tabId} is ${BLOCKED_NOTE} (${attachBlockHint(attachBlockKind(error) ?? "debugger")}); it stays yours and the next step retries.`,
    );
  }
}
