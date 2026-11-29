import type { WaitingItem } from "@graft/ui";

// The side panel's "Waiting on you" list: read from the engine (every hand-off pending in this
// browser, whichever chat, routine or sweep asked), refreshed while the panel is open. Open jumps
// to the blocked tab; Done answers the hand-off as the tab's own card would.

const REFRESH_MS = 2_500;

export async function readWaiting(): Promise<WaitingItem[]> {
  const rows = (await chrome.runtime
    .sendMessage({ kind: "graft.handoff.pending" })
    .catch(() => [])) as unknown;
  return Array.isArray(rows)
    ? (rows as WaitingItem[]).filter((row) => Number.isSafeInteger(row?.tabId))
    : [];
}

export async function openWaitingTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab) return;
  await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
}

export async function finishWaiting(tabId: number): Promise<void> {
  await chrome.runtime
    .sendMessage({ kind: "graft.handoff.answer", tabId, answer: "done" })
    .catch(() => undefined);
}

function same(a: readonly WaitingItem[], b: readonly WaitingItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => item.tabId === b[index]?.tabId && item.message === b[index]?.message)
  );
}

/** Keeps `onChange` fed with the list while the panel is open; returns the stop function. */
export function watchWaiting(onChange: (waiting: WaitingItem[]) => void): () => void {
  let last: WaitingItem[] = [];
  const tick = async () => {
    const next = await readWaiting();
    if (same(last, next)) return;
    last = next;
    onChange(next);
  };
  void tick();
  const timer = setInterval(() => void tick(), REFRESH_MS);
  return () => clearInterval(timer);
}
