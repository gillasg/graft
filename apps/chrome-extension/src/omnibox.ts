import { sidePanelSelectionKey } from "./sidebar-selection.js";

// Chrome's address bar is another way in: `graft <what you want>` opens the side panel on this
// tab with the question already running, no shortcut to remember. Recent asks come back as
// suggestions; nothing is sent anywhere until the user presses Enter.

const SEED_KEY = "graftPanelSeed";
const RUN_KEY = "graftPanelRun";
const RECENT_KEY = "graftOmniboxRecent";
const RECENT_MAX = 8;

export function installOmnibox(): void {
  if (!chrome.omnibox) return;
  chrome.omnibox.setDefaultSuggestion({
    description: "Ask Graft on this tab: %s",
  });
  chrome.omnibox.onInputChanged.addListener((text, suggest) => {
    void recentAsks().then((recent) => {
      const query = text.trim();
      const suggestions = [
        ...(query ? [{ content: query, description: `Ask Graft: ${escapeXml(query)}` }] : []),
        ...recent
          .filter((item) => item !== query && item.includes(query))
          .map((item) => ({
            content: item,
            description: `${escapeXml(item)} <dim>recent</dim>`,
          })),
      ].slice(0, 6);
      suggest(suggestions);
    });
  });
  chrome.omnibox.onInputEntered.addListener((text) => {
    void runFromOmnibox(text);
  });
}

async function runFromOmnibox(text: string): Promise<void> {
  const query = text.trim();
  if (!query) return;
  await rememberAsk(query);
  await askInPanel(query);
}

/** Seed a task and bring the side panel forward, with the task already running. */
export async function askInPanel(query: string): Promise<void> {
  const [tab] = await chrome.tabs
    .query({ active: true, lastFocusedWindow: true })
    .catch(() => [] as chrome.tabs.Tab[]);
  const windowId = tab?.windowId;
  const storage: Record<string, unknown> = { [SEED_KEY]: query, [RUN_KEY]: true };
  if (windowId !== undefined) storage[sidePanelSelectionKey(windowId)] = "";
  await chrome.storage.session.set(storage).catch(() => undefined);
  if (windowId === undefined) return;
  // Opening the panel needs the user's gesture; the omnibox submit carries it.
  try {
    await chrome.sidePanel.open({ windowId });
    return;
  } catch {
    // Older Chrome: the same panel as a tab, on the chat that is about to start.
  }
  const url = chrome.runtime.getURL("sidepanel.html");
  const existing = await chrome.tabs
    .query({ url: url + "*" })
    .then((tabs) => tabs.find((candidate) => candidate.windowId === windowId))
    .catch(() => undefined);
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true }).catch(() => undefined);
    return;
  }
  await chrome.tabs
    .create({ url, ...(windowId !== undefined ? { windowId } : {}) })
    .catch(() => undefined);
}

async function recentAsks(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(RECENT_KEY).catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const value = stored[RECENT_KEY];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function rememberAsk(query: string): Promise<void> {
  const recent = await recentAsks();
  const next = [query, ...recent.filter((item) => item !== query)].slice(0, RECENT_MAX);
  await chrome.storage.local.set({ [RECENT_KEY]: next }).catch(() => undefined);
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
