// Whose tab is it? A tab the agent opened is owned: the tidy-up may close it, and closing it closes
// it. A tab the user already had (attached, or acted on in place) is borrowed: the agent may read
// and drive it, but closing it only lets go — the user's tab stays open. Every close that the
// agent does make is explained once, so the model can say why a tab it was using went away.

export type TabOwnership = "owned" | "borrowed";

export type ClosedTabReason =
  | "closed by browser.closeTab"
  | "closed at the end of the run"
  | "closed after sitting idle"
  | "closed as an unused popup"
  | "closed by browser.reset";

export interface ClosedTabNote {
  tabId: number;
  url?: string;
  reason: ClosedTabReason;
  at: number;
}

const ownership = new Map<number, TabOwnership>();
const closed = new Map<string, ClosedTabNote[]>();

/** How many close notes one chat keeps, for its next cell's note. */
const MAX_NOTES_PER_CHAT = 20;
/** A channel is the chat id, or a tab owner key when the caller has no chat. */
const CHATLESS = "";

export function setTabOwnership(tabId: number, ownershipKind: TabOwnership): void {
  ownership.set(tabId, ownershipKind);
}

export function tabOwnership(tabId: number): TabOwnership | undefined {
  return ownership.get(tabId);
}

/** True only for a tab the agent opened; an unknown tab belongs to the user. */
export function isOwnedTab(tabId: number): boolean {
  return ownership.get(tabId) === "owned";
}

export function forgetTabOwnership(tabId: number): void {
  ownership.delete(tabId);
}

/** Records that a tab closed, with the sentence that explains it. */
export function noteClosedTab(tabId: number, reason: ClosedTabReason, url?: string): void {
  const key = CHATLESS;
  add(key, { tabId, reason, at: Date.now(), ...(url ? { url } : {}) });
}

/** Records a close against a chat, so that chat's next result can say what happened. */
export function noteChatClosedTab(
  chatId: string | undefined,
  tabId: number,
  reason: ClosedTabReason,
  url?: string,
): void {
  add(chatId ?? CHATLESS, { tabId, reason, at: Date.now(), ...(url ? { url } : {}) });
}

function add(key: string, note: ClosedTabNote): void {
  const notes = closed.get(key) ?? [];
  notes.push(note);
  while (notes.length > MAX_NOTES_PER_CHAT) notes.shift();
  closed.set(key, notes);
}

/**
 * The tabs that closed since `since`, for a cell's `closed_tabs` note: the chat's own closes plus
 * any tab closed without a chat. Reading drains them, so a close is explained exactly once.
 */
export function takeClosedTabs(chatId: string | undefined, since = 0): ClosedTabNote[] {
  const notes = [...(closed.get(chatId ?? CHATLESS) ?? []), ...(closed.get(CHATLESS) ?? [])]
    .filter((note) => note.at >= since)
    .sort((a, b) => a.at - b.at);
  const deduped = notes.filter(
    (note, index) => notes.findIndex((other) => other.tabId === note.tabId) === index,
  );
  if (chatId) closed.delete(chatId);
  closed.delete(CHATLESS);
  return deduped;
}

/** The `closed_tabs` line appended to a browser_code result, or "" when nothing closed. */
export function closedTabsNote(chatId: string | undefined, since = 0): string {
  const notes = takeClosedTabs(chatId, since);
  if (!notes.length) return "";
  const one = (note: ClosedTabNote) =>
    `tab ${note.tabId}${note.url ? ` (${note.url})` : ""}: ${note.reason}`;
  return `\nclosed_tabs: ${notes.map(one).join("; ")}. If you still need a tab, open it again and call page.keep() (keepTab()) so the tidy-up leaves it open.`;
}

/** Test seam: forget every ownership and note. */
export function resetTabOwnership(): void {
  ownership.clear();
  closed.clear();
}
