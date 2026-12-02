import { parseTrailingJson, runGraft } from "./cli-exec.mjs";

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
