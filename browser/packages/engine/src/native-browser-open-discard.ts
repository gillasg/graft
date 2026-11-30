// A tab openTab created but could not hand back (TARGET_LOST on about:blank, a reset run, a
// settle that found nothing) was a leak: it stayed open, untracked by the code that asked for it,
// so browser.tabs() hid it and nothing closed it. It is closed and forgotten instead.
import { followReplacement } from "./native-browser-tab-replaced.js";

export interface DiscardDeps {
  remove: (tabId: number) => Promise<unknown>;
  forget: (tabId: number) => unknown;
}

const chromeDeps = (forget: DiscardDeps["forget"]): DiscardDeps => ({
  remove: (tabId) => chrome.tabs.remove(tabId),
  forget,
});

/** Runs the rest of an open; if it throws, the created tab (and its swap) is closed first. */
export async function discardOnFailure<T>(
  tabId: number,
  work: () => Promise<T>,
  deps: DiscardDeps | DiscardDeps["forget"],
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const use = typeof deps === "function" ? chromeDeps(deps) : deps;
    for (const id of new Set([tabId, followReplacement(tabId)])) {
      use.forget(id);
      await use.remove(id).catch(() => undefined);
    }
    throw error;
  }
}
