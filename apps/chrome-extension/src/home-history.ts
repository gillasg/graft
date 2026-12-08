// First-run suggestions from the sites this person already visits. Only when they allowed the
// optional history permission; the hosts never leave this browser and nothing is invented.

const DAY = 24 * 60 * 60 * 1000;

/** Up to three tasks, one per top site, or an empty list without permission. */
export async function historySuggestions(): Promise<string[]> {
  if (!chrome.history) return [];
  const allowed = await chrome.permissions
    .contains({ permissions: ["history"] })
    .catch(() => false);
  if (!allowed) return [];
  const items = await chrome.history
    .search({ text: "", maxResults: 40, startTime: Date.now() - 30 * DAY })
    .catch(() => [] as chrome.history.HistoryItem[]);
  const hosts: string[] = [];
  for (const item of items) {
    if (!item.url) continue;
    try {
      const host = new URL(item.url).hostname.replace(/^www\./, "");
      if (!host || /^(chrome|chrome-extension|localhost|127\.)/.test(host)) continue;
      if (!hosts.includes(host)) hosts.push(host);
    } catch {
      /* A malformed history URL is skipped. */
    }
    if (hosts.length >= 3) break;
  }
  return hosts.map((host) => `Catch up on ${host}`);
}
