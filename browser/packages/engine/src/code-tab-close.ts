import { closeChatTab } from "./native-browser-tab-cleanup.js";

/**
 * browser.closeTab: validate the id here, then close it if the agent opened it. A tab the agent
 * borrowed (the user's own) is only detached from: closing it never closes the user's tab.
 */
export function closeTabCall(
  chatId: string,
  request: object,
): Promise<{ closed: number; detached?: boolean; note?: string }> {
  const tabId = Number((request as { tabId?: unknown }).tabId);
  if (!Number.isSafeInteger(tabId) || tabId < 0)
    throw new Error("INVALID_TARGET: browser.closeTab needs a tab id");
  return closeChatTab(chatId, tabId);
}
