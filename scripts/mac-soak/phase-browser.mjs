import { parseCellJson, runGraft, runGraftCell } from "./cli-exec.mjs";
import { closeTabsAdded, listTabCount } from "./graft-tabs.mjs";

// Capability matrix for browser control: multi-step interaction, iframes, one-call form filling,
// plain-language steps with the step cache, reading, crawl and search, browsing memory, network
// capture and the blocked-site rules.

const SESSION = "mac-soak-browser";
/** How much of a failed cell's own output the report keeps: the reason is in there. */
const FAIL_CHARS = 800;

/** A cell's result with the reason it failed: exit 1 alone hid what the CLI said on stderr. */
export function cellReport(res, detail, ok) {
  if (res.code === 0) return { ok: Boolean(ok), exitCode: 0, detail };
  return {
    ok: false,
    exitCode: res.code,
    timedOut: res.timedOut === true,
    stdout: res.stdout.trim().slice(-FAIL_CHARS),
    stderr: res.stderr.trim().slice(-FAIL_CHARS),
  };
}

async function controlCell() {
  // Deterministic fixture: the iframe and form fill stay local so their assertions are exact.
  const code = [
    'const page = await browser.openTab("https://example.com", { foreground: true });',
    "let result;",
    "try {",
    "  await page.waitForLoad();",
    "  await page.evaluate(() => {",
    '    const form = document.createElement("form");',
    '    form.id = "soak-form";',
    '    form.innerHTML = `<label>Email <input name="email"></label><label><input type="checkbox" name="agree"> I agree</label><button type="button" id="soak-act">Soak Act Button</button>`;',
    "    document.body.append(form);",
    '    const frame = document.createElement("iframe");',
    '    frame.id = "soak-frame";',
    '    frame.srcdoc = `<button id="soak-frame-btn" onclick="document.title=\'FRAME_CLICKED\'">Frame button</button>`;',
    "    document.body.append(frame);",
    "  });",
    "  await page.waitForTimeout(800);",
    "  const state = await page.state();",
    "  const stateLines = typeof state === 'string' ? state.split('\\n').filter(Boolean).length : null;",
    '  const filled = await page.fillForm({ Email: "soak@example.test", "I agree": true });',
    '  const values = await page.evaluate(() => ({ email: document.querySelector("#soak-form input[name=email]").value, agree: document.querySelector("#soak-form input[name=agree]").checked }));',
    "  const tree = await page.cdp('Page.getFrameTree');",
    "  const root = tree?.result ?? tree;",
    "  let frameId;",
    "  const walk = (node) => { if (!node) return; if (String(node.frame?.url ?? '').startsWith('about:srcdoc')) frameId = node.frame.id; for (const child of node.childFrames ?? []) walk(child); };",
    "  walk(root?.frameTree);",
    // No srcdoc frame is a result to report, never a thrown cell: the report says which part broke.
    "  let clickedValue = null;",
    "  if (frameId) {",
    "    const world = await page.cdp('Page.createIsolatedWorld', { frameId, worldName: 'soak' });",
    "    const worldBody = world?.result ?? world;",
    "    const clicked = await page.cdp('Runtime.evaluate', { expression: \"document.getElementById('soak-frame-btn').click(); document.title\", contextId: worldBody.executionContextId });",
    "    clickedValue = clicked?.result?.value ?? clicked?.value ?? null;",
    "  }",
    "  result = JSON.stringify({ controls: stateLines, filled: JSON.stringify(filled).slice(0, 120), values, frameIdFound: Boolean(frameId), frameTitle: clickedValue });",
    "} finally {",
    "  await page.close().catch(() => undefined);",
    "}",
    "return result;",
  ].join("\n");
  const res = await runGraftCell(code, { session: SESSION, timeoutSec: 90, timeoutMs: 95_000 });
  const detail = parseCellJson(res);
  return cellReport(
    res,
    detail,
    res.code === 0 &&
      detail?.values?.email === "soak@example.test" &&
      detail?.values?.agree === true &&
      detail?.frameTitle === "FRAME_CLICKED",
  );
}

async function actCell() {
  // Vector 2022 shows its table-of-contents button in the page titlebar only while the TOC is not
  // pinned to the sidebar; at the soak window's ~1280 px the sidebar takes it and only the pin/
  // unpin control remains (its label flips with state). A 1000 px viewport is the page's own
  // narrow layout, where the titlebar button is visible at every article.
  const code = [
    'const page = await browser.openTab("https://en.wikipedia.org/wiki/Apollo_11", { foreground: true });',
    "let result;",
    "try {",
    "  await page.waitForLoad();",
    "  await page.setViewportSize({ width: 1000, height: 800 });",
    "  await page.waitForTimeout(400);",
    "  const first = await page.act('click the Toggle the table of contents button');",
    "  const second = await page.act('click the Toggle the table of contents button');",
    "  const observed = await page.observe('every link in the Contents box');",
    "  const extracted = await page.extract('the article title');",
    "  const heading = await page.title();",
    "  result = JSON.stringify({ first: { ok: first?.ok, cached: first?.cached }, second: { ok: second?.ok, cached: second?.cached }, observed: Array.isArray(observed) ? observed.length : null, extracted: JSON.stringify(extracted).slice(0, 200), heading });",
    "} finally {",
    "  await page.close().catch(() => undefined);",
    "}",
    "return result;",
  ].join("\n");
  const res = await runGraftCell(code, { session: SESSION, timeoutSec: 180, timeoutMs: 190_000 });
  const detail = parseCellJson(res);
  return cellReport(
    res,
    detail,
    res.code === 0 &&
      detail?.first?.ok === true &&
      detail?.second?.cached === true &&
      /Apollo 11/i.test(String(detail?.heading ?? "")),
  );
}

// `graft search` searches chats and saved answers, not the web; the web search is
// `graft crawl search`. The crawl reads the page as Markdown (--json), the search prints rows.
export const READ_WEB_ARGS = {
  crawl: ["crawl", "https://en.wikipedia.org/wiki/Apollo_11", "--limit", "1", "--json"],
  search: ["crawl", "search", "Apollo 11", "--limit", "3"],
};

async function crawlAndSearch() {
  const crawl = await runGraft(READ_WEB_ARGS.crawl, { timeoutMs: 90_000 });
  const search = await runGraft(READ_WEB_ARGS.search, { timeoutMs: 90_000 });
  const ok = crawl.code === 0 && /Apollo 11/i.test(crawl.stdout) && search.code === 0;
  return {
    ok: ok && search.stdout.trim().length > 40,
    crawl: {
      exitCode: crawl.code,
      hasHeading: /Apollo 11/i.test(crawl.stdout),
      stderr: crawl.code === 0 ? undefined : crawl.stderr.trim().slice(-FAIL_CHARS),
    },
    search: {
      exitCode: search.code,
      bytes: search.stdout.trim().length,
      stderr: search.code === 0 ? undefined : search.stderr.trim().slice(-FAIL_CHARS),
    },
  };
}

async function memoryAndNetworkCell() {
  const code = [
    'const page = await browser.openTab("https://news.ycombinator.com", { foreground: true });',
    "await page.waitForLoad();",
    "await page.waitForTimeout(500);",
    "await page.network.start({ types: 'all' });",
    "await page.reload();",
    "await page.waitForLoad();",
    "const requests = await page.network.list({ match: 'ycombinator' });",
    // History is an optional permission: a clean Chrome profile never granted it, and that is a
    // machine fact to report, not a broken capability to fail the whole phase on.
    "let history = null, historyError = null;",
    "try { history = await browser.history.search('ycombinator', { max: 5 }); } catch (error) { historyError = String(error?.message ?? error).slice(0, 200); }",
    "let bookmarks = null, bookmarksError = null;",
    "try { bookmarks = await browser.bookmarks.search('wikipedia', { max: 5 }); } catch (error) { bookmarksError = String(error?.message ?? error).slice(0, 200); }",
    "const tabs = await browser.tabs();",
    "await page.close();",
    "return JSON.stringify({ requests: Array.isArray(requests) ? requests.length : null, history: Array.isArray(history) ? history.length : historyError, bookmarks: Array.isArray(bookmarks) ? bookmarks.length : bookmarksError, tabs: Array.isArray(tabs) ? tabs.length : null });",
  ].join("\n");
  const res = await runGraftCell(code, { session: SESSION, timeoutSec: 90, timeoutMs: 95_000 });
  const detail = parseCellJson(res);
  const historyOk =
    typeof detail?.history === "number" || /PERMISSION_NEEDED/.test(String(detail?.history));
  const ok =
    res.code === 0 &&
    typeof detail?.requests === "number" &&
    detail.requests > 0 &&
    historyOk &&
    typeof detail?.tabs === "number";
  return cellReport(res, detail, ok);
}

async function blockedRules() {
  const site = "example.org";
  const block = await runGraft(["block", site], { timeoutMs: 20_000 });
  let refused;
  let message;
  try {
    const res = await runGraftCell(
      'try { await browser.openTab("https://example.org"); return "opened"; } catch (error) { return "refused: " + String(error && error.message); }',
      { session: SESSION, timeoutSec: 30, timeoutMs: 35_000 },
    );
    message = res.stdout.trim().slice(-300);
    refused = /blocked/i.test(message);
  } finally {
    await runGraft(["unblock", site], { timeoutMs: 20_000 }).catch(() => undefined);
  }
  const listed = await runGraft(["blocked", "--json"], { timeoutMs: 15_000 });
  return {
    ok: block.code === 0 && refused,
    blockExit: block.code,
    refused,
    message,
    listExit: listed.code,
  };
}

export async function runBrowserPhase() {
  const baseline = await listTabCount();
  try {
    const control = await controlCell();
    const act = await actCell();
    const readWeb = await crawlAndSearch();
    const memory = await memoryAndNetworkCell();
    const rules = await blockedRules();
    return {
      ok: control.ok && act.ok && readWeb.ok && memory.ok && rules.ok,
      control,
      act,
      crawlAndSearch: readWeb,
      memoryAndNetwork: memory,
      blockedRules: rules,
      chatResults: [],
    };
  } finally {
    await closeTabsAdded(baseline, SESSION).catch(() => ({ closed: 0 }));
  }
}
