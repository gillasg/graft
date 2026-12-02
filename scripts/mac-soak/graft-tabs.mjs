import { parseTrailingJson, runGraft, runGraftCell } from "./cli-exec.mjs";

/** Every open tab, and how many of those are Graft's own extension pages. */
export async function listTabCount() {
  const res = await runGraft(["tabs", "--json"], { timeoutMs: 20_000 });
  const tabs = parseTrailingJson(res.stdout);
  if (!Array.isArray(tabs)) return { ok: false, total: 0, nonUi: 0, tabs: [] };
  const nonUi = tabs.filter((tab) => !tab.graftUi);
  return { ok: true, total: tabs.length, nonUi: nonUi.length, tabs };
}

export function tabLeak(before, after) {
  return {
    beforeTotal: before.total,
    beforeNonUi: before.nonUi,
    afterTotal: after.total,
    afterNonUi: after.nonUi,
    leakedTabs: Math.max(0, after.nonUi - before.nonUi),
  };
}

/** One phase's own tab change, so a leak names the phase that made it instead of only the total. */
export function tabDelta(before, after) {
  if (!before || !after) return null;
  return {
    beforeTotal: before.total,
    beforeNonUi: before.nonUi,
    afterTotal: after.total,
    afterNonUi: after.nonUi,
    addedNonUi: after.nonUi - before.nonUi,
    closedTotal: Math.max(0, before.total - after.total),
  };
}

/**
 * Closes the non-UI tabs a phase opened after its baseline. A chat can open a tab of its own
 * (a long task that follows a link); that tab is not the browser session's and `browser.reset()`
 * does not own it, so the phase would otherwise leak it into end-of-soak hygiene.
 */
export async function closeTabsAdded(before, session) {
  if (!before?.ok) return { closed: 0, ids: [] };
  const after = await listTabCount();
  if (!after.ok) return { closed: 0, ids: [] };
  const keep = new Set(
    before.tabs.map((tab) => tab.target?.tabId).filter((id) => Number.isSafeInteger(id)),
  );
  const ids = after.tabs
    .filter((tab) => !tab.graftUi && !keep.has(tab.target?.tabId))
    .map((tab) => tab.target?.tabId)
    .filter((id) => Number.isSafeInteger(id));
  if (!ids.length) return { closed: 0, ids: [] };
  const res = await runGraftCell(
    [
      `const ids = ${JSON.stringify(ids)};`,
      "for (const id of ids) {",
      "  try { await browser.closeTab(id); } catch { /* already gone */ }",
      "}",
      'return "closed";',
    ].join("\n"),
    { session, timeoutSec: 30, timeoutMs: 35_000 },
  );
  return { closed: res.code === 0 ? ids.length : 0, ids };
}
