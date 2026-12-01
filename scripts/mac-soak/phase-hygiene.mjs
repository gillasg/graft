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
  return parseCellJson(res) ?? { total: null, duplicates: null };
}

/** End-of-soak truth: daemon stutter added by the soak, tabs left open and duplicate bookmarks. */
export async function runHygienePhase(ctx) {
  const daemon = await auditDaemonLog();
  const stutter = diffDaemonAudit(ctx.daemonBefore, daemon);
  const tabs = await listTabCount();
  const leaks = tabLeak(ctx.tabBaseline ?? tabs, tabs);
  const bookmarks = await bookmarkDuplicates();
  return {
    ok: leaks.leakedTabs === 0 && bookmarks.duplicates === 0,
    daemon: { after: daemon, soak: stutter },
    tabs: leaks,
    bookmarks,
  };
}
