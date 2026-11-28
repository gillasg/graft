import { withLock } from "./native-browser-scheduler.js";

/** The parts of the chrome APIs page.bringToFront() uses, so tests can pass their own. */
export interface FrontApi {
  tabs: Pick<typeof chrome.tabs, "get" | "update">;
  tabGroups?: Pick<typeof chrome.tabGroups, "get" | "update">;
  windows?: Pick<typeof chrome.windows, "update">;
}

export interface FrontResult {
  tabId: number;
  windowId: number;
  active: true;
  expanded: boolean;
}

/** The tab id a page.bringToFront() request names: its bound target, or a bare tabId. */
function frontTabId(request: object): number {
  const { target, tabId } = request as { target?: unknown; tabId?: unknown };
  const fromTarget =
    target && typeof target === "object" ? (target as { tabId?: unknown }).tabId : target;
  const id = Number(fromTarget ?? tabId);
  if (!Number.isSafeInteger(id) || id < 0)
    throw new Error(
      "INVALID_TARGET: page.bringToFront needs a page from browser.openTab or browser.tabs()",
    );
  return id;
}

/**
 * page.bringToFront(): the person sees that tab. Its agent group is opened if it was folded away,
 * the tab becomes the active one and its window comes forward. Groups fold away again by
 * themselves once the person leaves the tab (native-browser-group-placement.ts).
 */
export async function bringTabToFront(
  request: object,
  api: FrontApi = chrome as unknown as FrontApi,
): Promise<FrontResult> {
  const tabId = frontTabId(request);
  const tab = await api.tabs.get(tabId).catch(() => undefined);
  if (!tab) throw new Error(`TARGET_LOST: tab ${tabId} is closed`);
  const windowId = tab.windowId;
  return withLock(`window:${windowId}`, async () => {
    let expanded = false;
    const groupId = tab.groupId ?? -1;
    if (groupId >= 0 && api.tabGroups) {
      const group = await api.tabGroups.get(groupId).catch(() => undefined);
      if (group?.collapsed) {
        await api.tabGroups.update(groupId, { collapsed: false }).catch(() => undefined);
        expanded = true;
      }
    }
    await api.tabs.update(tabId, { active: true });
    await api.windows?.update(windowId, { focused: true }).catch(() => undefined);
    return { tabId, windowId, active: true, expanded };
  });
}
