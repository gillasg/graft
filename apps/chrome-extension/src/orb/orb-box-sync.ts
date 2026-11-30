import { sidePanelSelectionKey } from "../sidebar-selection.js";
import {
  LAST_SITE,
  chatOnOpen,
  draftKey,
  followPanel,
  keptDraft,
  siteKey,
} from "./orb-box-rules.js";

// The cursor box's storage: which chat a tab's box is on (and the site it was on), the unsent
// draft, and following the side panel's choice of chat. All of it is session storage, so nothing
// outlives the browser session.

const LAST_CHAT = "graft-orb-chat:last";

function chatKey(tabId: number): string {
  return "graft-orb-chat:" + tabId;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The chat this tab's box opens on, for the site it opens on now. */
export async function rememberedChat(
  tabId: number,
  site: string,
  running: boolean,
): Promise<{ chatId?: string; borrowed: boolean }> {
  const keys = [chatKey(tabId), siteKey(tabId), LAST_CHAT, LAST_SITE];
  const stored = (await chrome.storage.session.get(keys).catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const own = text(stored[chatKey(tabId)]);
  const ownSite = text(stored[siteKey(tabId)]);
  const last = text(stored[LAST_CHAT]);
  const lastSite = text(stored[LAST_SITE]);
  return chatOnOpen({
    site,
    running,
    ...(own !== undefined ? { own } : {}),
    ...(ownSite ? { ownSite } : {}),
    ...(last ? { last } : {}),
    ...(lastSite ? { lastSite } : {}),
  });
}

export function rememberChat(tabId: number, chatId: string | undefined, site: string): void {
  void chrome.storage.session
    .set({
      [chatKey(tabId)]: chatId ?? "",
      [siteKey(tabId)]: site,
      [LAST_CHAT]: chatId ?? "",
      [LAST_SITE]: site,
    })
    .catch(() => undefined);
}

export async function loadDraft(tabId: number): Promise<string> {
  const stored = (await chrome.storage.session.get(draftKey(tabId)).catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return text(stored[draftKey(tabId)]) ?? "";
}

/** Kept on every keystroke, so a box closed any way (shortcut, Esc, a click away) keeps it. */
export function saveDraft(tabId: number, value: string): void {
  const kept = keptDraft(value);
  const write = kept
    ? chrome.storage.session.set({ [draftKey(tabId)]: kept })
    : chrome.storage.session.remove(draftKey(tabId));
  void write.catch(() => undefined);
}

export interface PanelFollow {
  boxChat(): string | undefined;
  busy(): boolean;
  follow(chatId: string | undefined): void;
}

/** The side panel in this tab's window chose another chat (or + for a new one): the box follows. */
export async function watchPanel(tabId: number, box: PanelFollow): Promise<void> {
  const windowId = (await chrome.tabs.get(tabId).catch(() => undefined))?.windowId;
  if (windowId === undefined) return;
  const key = sidePanelSelectionKey(windowId);
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[key];
    if (area !== "session" || !change) return;
    const choice = followPanel({
      before: text(change.oldValue),
      after: text(change.newValue),
      boxChat: box.boxChat(),
      busy: box.busy(),
    });
    if (choice.follow) box.follow(choice.chatId);
  });
}
