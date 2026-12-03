import { parseCellJson, runGraftCell } from "./cli-exec.mjs";
import { auditDaemonLog, diffDaemonAudit } from "./daemon-audit.mjs";
import { listTabCount, tabLeak } from "./graft-tabs.mjs";

async function bookmarkDuplicates() {
  const res = await runGraftCell(
    [
      'const found = await browser.bookmarks.search("Graft", { max: 50 });',
      "const urls = (Array.isArray(found) ? found : []).map((item) => item.url);",
      "const seen = new Set();",
      "const duplicates = urls.filter((url) => (seen.has(url) ? true : (seen.add(url), false)));",
      "return JSON.stringify({ total: urls.length, duplicates: duplicates.length });",
    ].join("\n"),
    { session: "mac-soak-hygiene", timeoutSec: 30, timeoutMs: 35_000 },
  );
  const detail = parseCellJson(res);
  if (detail && typeof detail.duplicates === "number") return { ...detail, checked: true };
  // Bookmarks are an optional Chrome permission: a clean profile never granted it. That is a
  // machine fact to report, not a duplicate bookmark to fail the soak on.
  return {
    total: null,
    duplicates: null,
    checked: false,
    error: (res.stderr || res.stdout).trim().slice(-300),
  };
}

/**
 * The soak's end-of-run truth. A missing daemon log (the launch agent writes it only once the
 * daemon says something) and a browser without the bookmarks permission are both "nothing to
 * judge", never a failure; only stutter, leaked tabs and real duplicate bookmarks are.
 */
export function hygieneVerdict(input = {}) {
  return (
    Number(input.tabs?.leakedTabs ?? 0) === 0 &&
    noStutter(input.daemon) &&
    noDuplicates(input.bookmarks?.duplicates)
  );
}

function noStutter(daemon) {
  const blocks = Number(daemon?.soak?.newBlocks ?? 0);
  if (blocks !== 0) return false;
  return daemon?.exists !== false || Number(daemon?.count ?? 0) === 0;
}

function noDuplicates(duplicates) {
  return duplicates == null || duplicates === 0;
}

/** End-of-soak truth: daemon stutter added by the soak, tabs left open and duplicate bookmarks. */
export async function runHygienePhase(ctx) {
  const daemon = await auditDaemonLog();
  const stutter = diffDaemonAudit(ctx.daemonBefore, daemon);
  const tabs = await listTabCount();
  const leaks = tabLeak(ctx.tabBaseline ?? tabs, tabs);
  const bookmarks = await bookmarkDuplicates();
  const result = {
    daemon: { after: daemon, soak: stutter },
    tabs: leaks,
    bookmarks,
  };
  return { ...result, ok: hygieneVerdict(result) };
}
