import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseCellJson, runGraftCell } from "./cli-exec.mjs";
import { detectSiteBlock, REAL_SITES, selectRoster, siteHost } from "./real-sites.mjs";

// The gauntlet: real Chrome against everyday production sites, one honest verdict each.
// Blocked sites are recorded with their screenshot and skipped; the sweep never fails on a wall.

const SESSION = "mac-soak-real-sites";
const MAX_ACTION_SITES = 10;
const VISIT_TIMEOUT_MS = 50_000;
const ACTION_TIMEOUT_MS = 300_000;

const ACTIONS = {
  "amazon.com": {
    search: {
      selector: "#twotabsearchtextbox",
      query: "usb cable",
      results: '[data-component-type="s-search-result"]',
    },
    network: true,
  },
  "youtube.com": {
    search: { selector: "input#search", query: "apollo 11 landing", results: "ytd-video-renderer" },
  },
  "github.com": { list: "article.Box-row", links: "article.Box-row h2 a", network: true },
  "news.ycombinator.com": { list: "tr.athing", click: "a.morelink", network: true },
  "en.wikipedia.org": {
    table: "table.infobox",
    links: "#mw-content-text a",
    network: true,
    scroll: true,
  },
  "reddit.com": { list: "shreddit-post, div[data-testid='post-container']" },
  "stackoverflow.com": { list: "div.s-post-summary", links: "h3 a" },
  "imdb.com": { list: "tbody tr", links: "a.ipc-title-link-wrapper" },
  "ebay.com": {
    search: { selector: "input[name='_nkw']", query: "usb cable", results: "li.s-item" },
    network: true,
  },
  "bbc.com": { links: "a[data-testid='internal-link'], h2 a" },
  "openlibrary.org": {
    search: {
      selector: "input[name='q']",
      query: "dune",
      results: "div.searchResultItem, li.searchResultItem",
    },
    links: "a",
  },
  "pypi.org": { list: "table tbody tr", links: "a" },
  "npmjs.com": { list: "table tbody tr" },
  "developer.mozilla.org": { list: "article a", links: "nav a", scroll: true },
  "arxiv.org": { list: "li.arxiv-result, dl#articles dt", links: "a", scroll: true },
  "flipkart.com": {
    search: { selector: "input[name='q']", query: "usb cable", results: "div[data-id]" },
    links: "a",
  },
  "apple.com": { list: "li", links: "a", scroll: true },
  "docs.stripe.com": { links: "a[href^='/api/']", scroll: true },
  "developers.cloudflare.com": { list: "li", links: "a", network: true },
  "scholar.google.com": {
    search: {
      selector: "input[name='q']",
      query: "attention is all you need",
      results: "div.gs_ri",
    },
  },
  "linkedin.com": { list: "li" },
};

async function copyShot(ctx, saved, name) {
  if (!saved) return null;
  const target = join(ctx.outDir, "screenshots", name);
  try {
    await copyFile(saved, target);
    const info = await stat(target);
    return info.size > 0 ? { name, bytes: info.size } : null;
  } catch {
    return null;
  }
}

export function visitCellCode(url, shotName) {
  return [
    `const page = await browser.openTab(${JSON.stringify(url)});`,
    "let result;",
    "try {",
    "  await page.waitForLoad({ timeout: 20000 }).catch(() => undefined);",
    "  await page.waitForTimeout(1200);",
    '  const title = await page.title().catch(() => "");',
    // page.url() is synchronous: chaining .catch on its string was a harness bug that made
    // fourteen of twenty-two reachable sites look unreachable.
    '  let finalUrl = "";',
    '  try { finalUrl = String(page.url() ?? ""); } catch { finalUrl = ""; }',
    "  const status = await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0).catch(() => 0);",
    "  const dpr = await page.evaluate(() => devicePixelRatio).catch(() => 0);",
    `  const shot = await page.screenshot({ path: ${JSON.stringify(shotName)} }).catch(() => null);`,
    '  const read = await page.read({ max: 6000 }).catch(() => ({ text: "" }));',
    "  result = JSON.stringify({ title, finalUrl, status, dpr, text: String(read?.text ?? ''), saved: shot?.saved ?? null });",
    "} finally {",
    "  await page.close().catch(() => undefined);",
    "}",
    "return result;",
  ].join("\n");
}

function visitStatus(detail, block) {
  if (!detail) return "unreachable";
  if (block.blocked) return "blocked";
  return "loaded";
}

function visitBlockFields(block, status) {
  if (status !== "blocked") return { blockedReason: null, blockEvidence: null };
  return { blockedReason: block.reason, blockEvidence: block.evidence };
}

function visitError(status, res) {
  if (status !== "unreachable") return null;
  return res.stderr.trim().slice(-300) || `exit ${res.code}`;
}

function shotFields(shot) {
  if (!shot) return { screenshot: null, screenshotBytes: 0 };
  return { screenshot: shot.name, screenshotBytes: shot.bytes };
}

function visitRecord(site, detail, block, shot, res) {
  const status = visitStatus(detail, block);
  return {
    site: site.url,
    slug: site.slug,
    category: site.category,
    heavy: Boolean(site.heavy),
    status,
    ...visitBlockFields(block, status),
    finalUrl: String(detail?.finalUrl ?? "").slice(0, 300),
    title: String(detail?.title ?? "").slice(0, 160),
    httpStatus: Number(detail?.status) || null,
    devicePixelRatio: Number(detail?.dpr) || null,
    textChars: String(detail?.text ?? "").length,
    ...shotFields(shot),
    error: visitError(status, res),
  };
}

async function visitSite(ctx, site) {
  const shotName = `site-${site.slug}.png`;
  const res = await runGraftCell(visitCellCode(site.url, shotName), {
    session: SESSION,
    timeoutSec: 45,
    timeoutMs: VISIT_TIMEOUT_MS,
  });
  const detail = parseCellJson(res);
  const block = detectSiteBlock({
    url: detail?.finalUrl || site.url,
    title: detail?.title,
    text: detail?.text,
    status: detail?.status,
  });
  const shot = await copyShot(ctx, detail?.saved, shotName);
  return visitRecord(site, detail, block, shot, res);
}

function actionCell(urls, recipes) {
  return [
    `const recipes = ${JSON.stringify(recipes)};`,
    `const urls = ${JSON.stringify(urls)};`,
    "const results = await browser.pool(urls, async (page, url) => {",
    "  const recipe = recipes[url] || {};",
    "  const out = { url, error: null };",
    "  try {",
    "    await page.waitForLoad({ timeout: 30000 }).catch(() => undefined);",
    "    await page.waitForTimeout(800);",
    '    out.title = await page.title().catch(() => "");',
    "    const read = await page.read({ max: 3500 }).catch(() => null);",
    '    out.readChars = String(read?.text ?? "").length;',
    "    if (recipe.list) { const list = await page.list(recipe.list, { max: recipe.listMax || 12 }).catch(() => null); out.list = { selector: recipe.list, count: list?.count ?? null, complete: list?.complete ?? null }; }",
    "    if (recipe.table) { const rows = await page.table(recipe.table).catch(() => null); out.table = { selector: recipe.table, rows: rows && typeof rows === 'object' ? (Array.isArray(rows) ? rows.length : Object.keys(rows).length) : null }; }",
    "    if (recipe.links) { const links = await page.links(recipe.links).catch(() => null); out.links = Array.isArray(links) ? links.length : null; }",
    "    if (recipe.search) {",
    "      const filled = await page.locator(recipe.search.selector).fill(recipe.search.query, { commit: 'enter' }).catch((error) => ({ error: String(error?.message ?? error) }));",
    "      await page.waitForTimeout(2500);",
    "      const found = await page.list(recipe.search.results, { max: 12 }).catch(() => null);",
    "      out.search = { query: recipe.search.query, filled: filled?.value ?? null, results: found?.count ?? null, error: filled?.error ?? null };",
    "    }",
    "    if (recipe.click) { const receipt = await page.locator(recipe.click).first().click().catch((error) => ({ error: String(error?.message ?? error) })); out.click = { target: recipe.click, outcome: receipt?.outcome ?? null, error: receipt?.error ?? null }; }",
    "    if (recipe.scroll) {",
    "      const before = await page.evaluate(() => window.scrollY).catch(() => null);",
    "      await page.evaluate(() => window.scrollBy(0, 900)).catch(() => undefined);",
    "      await page.waitForTimeout(600);",
    "      const after = await page.evaluate(() => window.scrollY).catch(() => null);",
    "      out.scroll = { from: before, to: after };",
    "    }",
    "    const consoleLog = await page.console({ errors: true }).catch(() => null);",
    "    out.consoleErrors = Array.isArray(consoleLog) ? consoleLog.length : null;",
    "    if (recipe.network) {",
    "      await page.network.start({ types: 'all' }).catch(() => undefined);",
    "      await page.reload().catch(() => undefined);",
    "      await page.waitForLoad({ timeout: 30000 }).catch(() => undefined);",
    "      await page.waitForTimeout(1200);",
    "      const requests = await page.network.list({}).catch(() => null);",
    "      out.network = { requests: Array.isArray(requests) ? requests.length : null };",
    "    }",
    '    const slug = new URL(url).host.replace(/^www\\./, "").replace(/[^a-z0-9.-]/gi, "-");',
    '    const shot = await page.screenshot({ path: "action-" + slug + ".png" }).catch(() => null);',
    "    out.saved = shot?.saved ?? null;",
    "  } catch (error) { out.error = String(error?.message ?? error); }",
    "  return out;",
    "}, { concurrency: 3, retries: 1, keepTabs: false });",
    "return JSON.stringify(results);",
  ].join("\n");
}

/** `browser.pool` answers [{ok, item, value | error}], not the worker's value alone. */
export function poolEntry(entry) {
  const wrapped = Boolean(entry) && Object.hasOwn(entry, "item");
  const value = wrapped ? (entry.value ?? {}) : (entry ?? {});
  return {
    url: wrapped ? entry.item : value?.url,
    value,
    ok: entry?.ok !== false && !value?.error,
  };
}

/** Round-robin across categories so the action sweep covers old and new sites, not the first six. */
export function actionTargets(sites, limit = MAX_ACTION_SITES) {
  const groups = new Map();
  for (const site of sites) {
    const list = groups.get(site.category) ?? [];
    list.push(site);
    groups.set(site.category, list);
  }
  const picked = [];
  let progressed = true;
  while (picked.length < limit && progressed) {
    progressed = false;
    for (const list of groups.values()) {
      const site = list.shift();
      if (!site) continue;
      picked.push(site);
      progressed = true;
      if (picked.length === limit) break;
    }
  }
  return picked;
}

async function runActionSweep(ctx, cleanSites) {
  const targets = actionTargets(cleanSites, ctx.maxActionSites ?? MAX_ACTION_SITES);
  if (targets.length === 0) return [];
  const urls = targets.map((site) => site.site);
  const recipes = Object.fromEntries(
    targets.map((site) => [site.site, ACTIONS[siteHost(site.site)] ?? { listMax: 8 }]),
  );
  const res = await runGraftCell(actionCell(urls, recipes), {
    session: `${SESSION}-actions`,
    timeoutSec: 280,
    timeoutMs: ACTION_TIMEOUT_MS,
  });
  const details = parseCellJson(res);
  if (!Array.isArray(details)) {
    const error = res.stderr.trim().slice(-300) || `action cell exit ${res.code}`;
    for (const site of targets) site.actions = { ok: false, error };
    return [];
  }
  const acted = [];
  for (const entry of details) {
    const { url, value, ok } = poolEntry(entry);
    const site = targets.find((candidate) => candidate.site === url);
    if (!site) continue;
    const shot = await copyShot(ctx, value?.saved, `site-actions-${site.slug}.png`);
    site.actions = { ok, ...value, saved: undefined, screenshot: shot?.name ?? null };
    if (ok) acted.push(site.slug);
  }
  return acted;
}

function tally(sites, acted) {
  const count = (status) => sites.filter((site) => site.status === status).length;
  const loaded = sites.filter((site) => site.status === "loaded");
  return {
    total: sites.length,
    loaded: loaded.length,
    blocked: count("blocked"),
    unreachable: count("unreachable"),
    acted: acted.length,
    retina: loaded.filter((site) => Number(site.devicePixelRatio) >= 2).length,
    withShots: loaded.filter((site) => site.screenshot).length,
  };
}

async function resetSessionTabs(session) {
  const res = await runGraftCell('await browser.reset(); return "reset";', {
    session,
    timeoutSec: 30,
    timeoutMs: 35_000,
  });
  return res.code === 0;
}

export async function runRealSitesPhase(ctx) {
  await mkdir(join(ctx.outDir, "screenshots"), { recursive: true });
  const roster = selectRoster(ctx.siteLimit ?? REAL_SITES.length);
  try {
    const sites = [];
    for (const site of roster) sites.push(await visitSite(ctx, site));
    const clean = sites.filter((site) => site.status === "loaded");
    const acted = await runActionSweep(ctx, clean);
    const summary = tally(sites, acted);
    const proof = {
      sites,
      summary,
      blocked: sites.filter((site) => site.status === "blocked").map((site) => site.slug),
      unreachable: sites.filter((site) => site.status === "unreachable").map((site) => site.slug),
    };
    await writeFile(
      join(ctx.outDir, "real-sites.json"),
      `${JSON.stringify(proof, null, 2)}\n`,
      "utf8",
    );
    return {
      ok:
        sites.length === roster.length &&
        summary.loaded >= 1 &&
        summary.withShots === summary.loaded,
      ...proof,
      shots: sites.flatMap((site) => [site.screenshot, site.actions?.screenshot]).filter(Boolean),
      chatResults: [],
    };
  } finally {
    await resetSessionTabs(SESSION).catch(() => false);
    await resetSessionTabs(`${SESSION}-actions`).catch(() => false);
  }
}
