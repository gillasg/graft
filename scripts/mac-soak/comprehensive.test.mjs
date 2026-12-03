import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { execAsync, freeLocalPort, waitFor } from "./cli-exec.mjs";
import {
  buildFilmstrip,
  DEFAULT_RENDERERS,
  isSiteFrame,
  isUiFrame,
  orderFilmstripFrames,
  pngSizeFromBuffer,
  UI_CATEGORY_ORDER,
  UI_GRID_FILE,
  SITES_GRID_FILE,
  VISUAL_INDEX_FILE,
} from "./filmstrip.mjs";
import { collectLiteralSecrets, redactForArtifacts } from "./leak-guard.mjs";
import {
  distinctSecondWindow,
  freshDaemonPid,
  launchdPid,
  launchdRunning,
  managedDaemonPids,
  windowIdsOf,
} from "./macos-windows.mjs";
import { privateQaDir } from "./opencode-run.mjs";
import { runMacosUxPhase, UX_SHOTS, uxChecks, uxPlan } from "./phase-macos-ux.mjs";
import { hygieneVerdict } from "./phase-hygiene.mjs";
import {
  buildMappingPrompt,
  defaultParamsFromFind,
  extractRefs,
  mappingTargets,
  pickReadOperation,
} from "./phase-mcp.mjs";
import { actionTargets, visitCellCode } from "./phase-real-sites.mjs";
import { buildQaBrief } from "./qa-brief.mjs";
import { chatStates, startedSince } from "./chat-probe.mjs";
import { detectSiteBlock, findRealSite, REAL_SITES, selectRoster } from "./real-sites.mjs";
import { dryPhaseNames, parseSoakArgs, runMacSoak, suiteProfile } from "./run.mjs";
import { clickByTextExpression, panelViewport, parsePanelStats } from "./side-panel-audit.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function writeFrames(dir, names) {
  await mkdir(dir, { recursive: true });
  for (const name of names) await writeFile(join(dir, name), PNG_1X1);
}

async function readPngFile(path) {
  const buffer = await readFile(path);
  return { size: buffer.length, size2d: pngSizeFromBuffer(buffer) };
}

function chromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.SOAK_CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/opt/google/chrome/chrome",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ].filter(Boolean);
  return candidates.find((path) => existsSync(path));
}

async function startHeadlessChrome() {
  const binary = chromeBinary();
  if (!binary) return null;
  const port = await freeLocalPort();
  const profile = await mkdtemp(join(tmpdir(), "mac-soak-chrome-"));
  const child = spawn(
    binary,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const ready = await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => undefined);
      return res?.ok ? true : undefined;
    },
    15_000,
    300,
  );
  if (!ready) {
    child.kill("SIGKILL");
    await rm(profile, { recursive: true, force: true });
    return null;
  }
  return {
    port,
    stop: async () => {
      child.kill("SIGTERM");
      await waitFor(async () => child.exitCode !== null, 5000, 150);
      if (child.exitCode === null) child.kill("SIGKILL");
      await rm(profile, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

function hasFfmpeg() {
  return execAsync("ffmpeg", ["-version"], { timeoutMs: 5000 }).then((res) => res.code === 0);
}

test("real-sites roster is 22 unique everyday sites with the nine new production URLs", () => {
  assert.equal(REAL_SITES.length, 22);
  assert.equal(new Set(REAL_SITES.map((site) => site.slug)).size, 22);
  assert.equal(new Set(REAL_SITES.map((site) => site.url)).size, 22);
  const roster = REAL_SITES.map((site) => site.url).join("\n");
  const expected = [
    "https://www.amazon.com",
    "https://www.youtube.com",
    "https://github.com/trending",
    "https://news.ycombinator.com",
    "https://en.wikipedia.org/wiki/Apollo_11",
    "https://www.reddit.com/r/programming",
    "https://stackoverflow.com/questions",
    "https://www.imdb.com/chart/top/",
    "https://www.ebay.com",
    "https://www.bbc.com/news",
    "https://openlibrary.org",
    "https://pypi.org/project/requests/",
    "https://www.npmjs.com/package/react",
    "https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API",
    "https://arxiv.org/list/cs.AI/recent",
    "https://www.flipkart.com",
    "https://www.apple.com/mac/",
    "https://docs.stripe.com/api",
    "https://developers.cloudflare.com/",
    "https://news.ycombinator.com/item?id=1",
    "https://scholar.google.com/scholar?q=attention+is+all+you+need",
    "https://www.linkedin.com/jobs/search?keywords=software+engineer",
  ];
  for (const url of expected) assert.ok(roster.includes(url), `roster must include ${url}`);
  assert.equal(roster.includes("example.com"), false);
  for (const site of REAL_SITES) {
    assert.match(site.slug, /^[a-z0-9-]+$/);
    assert.match(site.url, /^https:\/\//);
    assert.ok(site.category.length > 0);
  }
  assert.equal(findRealSite("https://www.apple.com/mac/")?.slug, "apple-mac");
  assert.equal(selectRoster(13).length, 13);
  assert.equal(selectRoster(0).length, 22);
  assert.equal(selectRoster("22").length, 22);
});

test("site block detection names login walls and CAPTCHAs and never fails a clean page", () => {
  const linkedin = detectSiteBlock({
    url: "https://www.linkedin.com/authwall?trk=guest",
    title: "LinkedIn",
    text: "",
    status: 200,
  });
  assert.equal(linkedin.blocked, true);
  assert.equal(linkedin.reason, "login-wall");
  assert.ok(linkedin.evidence.includes("authwall"));

  const signInTitle = detectSiteBlock({ title: "Sign in | LinkedIn", text: "", status: 200 });
  assert.equal(signInTitle.blocked, true);
  assert.equal(signInTitle.reason, "login-wall");

  const joinWall = detectSiteBlock({
    url: "https://www.linkedin.com/jobs/search",
    title: "Jobs",
    text: "Join LinkedIn to see who you know",
    status: 200,
  });
  assert.equal(joinWall.blocked, true);
  assert.equal(joinWall.reason, "login-wall");

  const scholar = detectSiteBlock({
    url: "https://scholar.google.com/scholar?q=x",
    title: "Google Scholar",
    text: "Our systems have detected unusual traffic from your computer network.",
    status: 200,
  });
  assert.equal(scholar.blocked, true);
  assert.equal(scholar.reason, "google-block");

  for (const status of [403, 429, 503]) {
    const hit = detectSiteBlock({ status });
    assert.equal(hit.blocked, true);
    assert.equal(hit.reason, `http-${status}`);
  }
  const apple = detectSiteBlock({
    url: "https://www.apple.com/mac/",
    title: "Mac - Apple",
    text: "Shop the latest Mac laptops. Sign in to save your bag.",
    status: 200,
  });
  assert.equal(apple.blocked, false);
  assert.equal(apple.reason, null);
  const wikipedia = detectSiteBlock({
    url: "https://en.wikipedia.org/wiki/Apollo_11",
    title: "Apollo 11 - Wikipedia",
    text: "Apollo 11 was the American spaceflight that first landed humans on the Moon.",
    status: 200,
  });
  assert.equal(wikipedia.blocked, false);
  const cloudflareDocs = detectSiteBlock({
    url: "https://developers.cloudflare.com/",
    title: "Cloudflare Docs",
    text: "Access Denied errors and 403 responses are explained in the troubleshooting guide.",
    status: 200,
  });
  assert.equal(cloudflareDocs.blocked, false);
  assert.equal(cloudflareDocs.reason, null);
});

test("filmstrip classifies UI and site frames into dedicated contact sheets", () => {
  assert.equal(isUiFrame("cursor-box-answer.png"), true);
  assert.equal(isUiFrame("ux-multistep-answer.png"), true);
  assert.equal(isUiFrame("sp-collapsed.png"), true);
  assert.equal(isUiFrame("sp-collapsed-cdp.png"), true);
  assert.equal(isUiFrame("macos-multiwindow.png"), true);
  assert.equal(isUiFrame("handoff-waiting-on-you.png"), true);
  assert.equal(isUiFrame("site-amazon.png"), false);
  assert.equal(isSiteFrame("site-amazon.png"), true);
  assert.equal(isSiteFrame("site-actions-github-trending.png"), true);
  assert.equal(isSiteFrame("ux-stop-recovered.png"), false);
});

async function assertThreeSheets(result, dir) {
  assert.equal(result.ok, true);
  assert.ok(result.grid?.endsWith("mac-soak-grid.png"));
  assert.ok(result.uiGrid?.endsWith(UI_GRID_FILE));
  assert.ok(result.sitesGrid?.endsWith(SITES_GRID_FILE));
  for (const path of [result.grid, result.uiGrid, result.sitesGrid]) {
    const png = await readPngFile(path);
    assert.ok(png.size > 0);
    assert.deepEqual(png.size2d, { width: 1, height: 1 });
  }
  const uiSheet = result.sheets.find((sheet) => sheet.name === UI_GRID_FILE);
  assert.equal(uiSheet.plan.frameCount, 12);
  assert.equal(uiSheet.attempts[0].renderer, "ffmpeg");
  assert.equal(uiSheet.attempts[0].ok, true);
  const siteSheet = result.sheets.find((sheet) => sheet.name === SITES_GRID_FILE);
  assert.equal(siteSheet.plan.frameCount, 4);
  const index = await readFile(join(dir, VISUAL_INDEX_FILE), "utf8");
  assert.ok(index.includes("ux-multistep-answer.png"));
  assert.ok(index.includes("phase6b-macos-ux-resilience"));
  assert.ok(index.includes("site-actions-github-trending.png"));
  assert.ok(index.includes("phase6-real-big-sites"));
  assert.ok(index.includes("1×1"));
}

test("filmstrip renders overview, UI and sites sheets plus the visual index", async () => {
  const root = await mkdtemp(join(tmpdir(), "mac-soak-grids-"));
  const dir = join(root, "screenshots");
  const names = [
    "cursor-box-open.png",
    "cursor-box-answer.png",
    "ux-multistep-running.png",
    "ux-multistep-answer.png",
    "sp-collapsed.png",
    "sp-expanded.png",
    "sp-controls.png",
    "sp-narrow.png",
    "sp-wide.png",
    "macos-multiwindow.png",
    "handoff-waiting-on-you.png",
    "post-features.png",
    "site-amazon.png",
    "site-apple-mac.png",
    "site-actions-github-trending.png",
    "site-actions-amazon.png",
  ];
  const renderers = {
    ffmpeg: async ({ outPath }) => {
      await writeFile(outPath, PNG_1X1);
      return { ok: true, bytes: PNG_1X1.length };
    },
    chrome: async () => ({ ok: false, reason: "not-needed" }),
  };
  try {
    await writeFrames(dir, names);
    const uiNames = names.filter(isUiFrame);
    const ordered = orderFilmstripFrames(uiNames, 16, UI_CATEGORY_ORDER);
    assert.equal(ordered.length, uiNames.length);
    assert.ok(ordered.includes("ux-multistep-answer.png"));
    assert.equal(
      ordered.some((name) => isSiteFrame(name)),
      false,
    );
    const result = await buildFilmstrip({ outDir: root, renderers });
    await assertThreeSheets(result, dir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ffmpeg renders the overview, UI and sites grids as valid Retina PNGs", async (t) => {
  if (process.platform === "win32")
    return t.skip("real renderers are exercised on macOS and Linux");
  if (!(await hasFfmpeg())) return t.skip("ffmpeg is not installed");
  const root = await mkdtemp(join(tmpdir(), "mac-soak-ffmpeg-"));
  const dir = join(root, "screenshots");
  const names = [
    "cursor-box-open.png",
    "cursor-box-answer.png",
    "ux-multistep-answer.png",
    "sp-collapsed.png",
    "macos-multiwindow.png",
    "site-amazon.png",
    "site-apple-mac.png",
    "site-actions-amazon.png",
  ];
  try {
    await writeFrames(dir, names);
    const result = await buildFilmstrip({ outDir: root });
    assert.equal(result.ok, true, JSON.stringify(result.sheets));
    for (const path of [result.grid, result.uiGrid, result.sitesGrid]) {
      const png = await readPngFile(path);
      assert.ok(png.size > 1000, `${path} must be a non-empty PNG`);
      assert.ok(png.size2d.width >= 1900);
      assert.ok(png.size2d.height >= 300);
    }
    for (const path of [result.grid, result.uiGrid]) {
      const png = await readPngFile(path);
      assert.ok(png.size2d.height >= 600);
    }
    const index = await readFile(join(dir, VISUAL_INDEX_FILE), "utf8");
    assert.ok(index.includes("cursor-box-open.png"));
    assert.ok(index.includes("phase8-filmstrip"));
    assert.ok(index.includes("mac-soak-ui-grid.png"));
    assert.ok(index.includes("mac-soak-sites-grid.png"));
    assert.ok(index.includes("×"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("headless Chrome renders the grids when ffmpeg is unavailable", async (t) => {
  if (process.platform === "win32")
    return t.skip("real renderers are exercised on macOS and Linux");
  const chrome = await startHeadlessChrome();
  if (!chrome) return t.skip("no local Chrome binary for the CDP fallback");
  const root = await mkdtemp(join(tmpdir(), "mac-soak-chrome-grid-"));
  const dir = join(root, "screenshots");
  try {
    await writeFrames(dir, [
      "cursor-box-open.png",
      "ux-multistep-answer.png",
      "sp-collapsed.png",
      "site-amazon.png",
      "site-actions-amazon.png",
    ]);
    const result = await buildFilmstrip({
      outDir: root,
      cdpPort: chrome.port,
      renderers: {
        ffmpeg: async () => ({ ok: false, reason: "forced-screen-fallback" }),
        chrome: DEFAULT_RENDERERS.chrome,
      },
    });
    assert.equal(result.ok, true, JSON.stringify(result.sheets));
    for (const path of [result.grid, result.uiGrid, result.sitesGrid]) {
      const png = await readPngFile(path);
      assert.ok(png.size > 1000);
      assert.ok(png.size2d.width >= 1900);
    }
    const sheet = result.sheets.find((entry) => entry.name === UI_GRID_FILE);
    assert.deepEqual(
      sheet.attempts.map((attempt) => attempt.renderer),
      ["ffmpeg", "chrome"],
    );
    assert.equal(sheet.attempts[1].ok, true);
  } finally {
    await chrome.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("action sweep round-robins categories so new sites are driven, not just the first six", () => {
  const sites = REAL_SITES.map((site) => ({ ...site, status: "loaded" }));
  const picked = actionTargets(sites, 10);
  assert.equal(picked.length, 10);
  assert.equal(new Set(picked.map((site) => site.category)).size >= 6, true);
  assert.ok(
    picked.some((site) => ["arxiv-cs-ai", "mdn-fetch-api", "apple-mac"].includes(site.slug)),
  );
  assert.equal(actionTargets(sites, 3).length, 3);
  assert.deepEqual(actionTargets([], 10), []);
});

test("phase-macos-ux plans every required Retina state and dry-runs cleanly", async () => {
  for (const name of [
    "ux-multistep-running",
    "ux-multistep-answer",
    "ux-midrun-tabswitch",
    "ux-stop-recovered",
    "sp-collapsed",
    "sp-expanded",
    "sp-controls",
    "sp-narrow",
    "sp-wide",
    "macos-multiwindow",
  ]) {
    assert.ok(UX_SHOTS.includes(name), `UX phase must capture ${name}`);
  }
  assert.equal(uxPlan().length, UX_SHOTS.length);
  for (const shot of uxPlan()) assert.equal(shot.file, `${shot.name}.png`);
  const dry = await runMacosUxPhase({ dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.skipped, true);
  assert.equal(dry.reason, "dry-run");
  assert.equal(dry.shots.length, UX_SHOTS.length);
  assert.deepEqual(uxChecks({}), {
    multiStep: false,
    midStream: false,
    sidePanel: false,
    multiWindow: false,
    launchAgent: false,
  });
  assert.equal(
    Object.values(
      uxChecks({
        multiStep: { ok: true },
        midStream: { ok: true },
        sidePanel: { ok: true },
        multiWindow: { ok: true },
        launchAgent: { ok: true },
      }),
    ).every(Boolean),
    true,
  );
});

test("macOS window, LaunchAgent and side panel helpers parse real command output", () => {
  const print = "gui/501/com.graft.daemon = {\n\tstate = running\n\tpid = 4242\n}";
  assert.equal(launchdPid(print), 4242);
  assert.equal(launchdRunning(print), true);
  assert.equal(launchdPid("state = waiting"), null);
  assert.equal(launchdRunning("state = waiting"), false);

  const ps = [
    " 111 node apps/daemon/dist/main.js --managed-daemon",
    " 222 node apps/daemon/dist/main.js --managed-daemon --dev-handshake",
    " 333 node apps/cli/dist/cli.js doctor",
    " 444 /usr/local/node /repo/apps/daemon/dist/main.js --managed-daemon",
  ].join("\n");
  assert.deepEqual(managedDaemonPids(ps), [111, 444]);

  const before = { managed: [111], launchd: 111 };
  assert.equal(freshDaemonPid(before, { managed: [222] }), 222);
  assert.equal(freshDaemonPid(before, { managed: [111] }), null);
  assert.equal(freshDaemonPid({}, { managed: [333] }), 333);

  assert.deepEqual(windowIdsOf([{ windowId: 1 }, { windowId: 1 }, { windowId: 9 }]), [1, 9]);
  assert.equal(distinctSecondWindow(9, [{ windowId: 1 }, { windowId: 9 }]), true);
  assert.equal(distinctSecondWindow(1, [{ windowId: 1 }]), false);
  assert.equal(distinctSecondWindow(9, [{ windowId: 1 }]), false);

  assert.deepEqual(panelViewport("narrow"), {
    width: 380,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  assert.equal(panelViewport("wide").width, 760);
  const stats = parsePanelStats("Worked for 12s\nThinking\nGemini 4 Hydrogen · Medium");
  assert.equal(stats.workedFor, true);
  assert.equal(stats.thinking, true);
  assert.equal(stats.controls, true);
  assert.equal(parsePanelStats("Stopped").stopped, true);
  assert.ok(
    clickByTextExpression("worked for|thinking").includes('new RegExp("worked for|thinking", "i")'),
  );
});

test("hygiene judges stutter, leaks and duplicates, never a missing optional log", () => {
  const clean = {
    tabs: { leakedTabs: 0 },
    daemon: { exists: false, count: 0, soak: { newBlocks: 0 } },
    bookmarks: { duplicates: null, checked: false },
  };
  assert.equal(hygieneVerdict(clean), true, "no daemon log yet and no bookmarks permission");
  assert.equal(hygieneVerdict({ ...clean, tabs: { leakedTabs: 1 } }), false);
  assert.equal(
    hygieneVerdict({ ...clean, daemon: { exists: true, soak: { newBlocks: 2 } } }),
    false,
    "a stutter the soak added is a failure",
  );
  assert.equal(hygieneVerdict({ ...clean, bookmarks: { duplicates: 2, checked: true } }), false);
  assert.equal(hygieneVerdict({ ...clean, bookmarks: { duplicates: 0, checked: true } }), true);
});

test("the macOS window shortcut check opens beside a tab, not a window id", async () => {
  const source = await readFile(new URL("./macos-windows.mjs", import.meta.url), "utf8");
  assert.match(source, /windowOf: \$\{anchorTabId\}/);
  assert.match(source, /windowTabChecks\(ctx, facts\.tabId\)/);
  assert.doesNotMatch(source, /windowTabChecks\(ctx, facts\.windowId\)/);
});

test("the plain-words act target is visible at the viewport the cell sets", async () => {
  const source = await readFile(new URL("./phase-browser.mjs", import.meta.url), "utf8");
  const act = source.slice(source.indexOf("async function actCell"));
  assert.ok(act.indexOf("setViewportSize({ width: 1000") < act.indexOf("page.act("));
});

test("suite profiles parse into standard or comprehensive phase plans", () => {
  const standard = parseSoakArgs(["--suite", "standard"]);
  assert.equal(standard.suite, "standard");
  assert.equal(standard.siteLimit, 13);
  assert.equal(standard.macosUx, false);
  assert.equal(standard.dualSite, false);
  assert.deepEqual(dryPhaseNames(standard), [
    "phase1-health-daemon",
    "phase2-cursor-box",
    "phase3-browser-capabilities",
    "phase4-site-abilities-mcp",
    "phase5-boosts-watchers-record-keychain",
    "phase6-real-big-sites",
    "phase7-hygiene",
    "phase8-filmstrip",
  ]);

  const full = parseSoakArgs([]);
  assert.equal(full.suite, "comprehensive");
  assert.equal(full.siteLimit, 22);
  assert.equal(full.macosUx, true);
  assert.equal(full.dualSite, true);
  assert.equal(full.secondSite, "https://hn.algolia.com");
  const names = dryPhaseNames(full);
  assert.equal(names.length, 9);
  assert.equal(names.indexOf("phase6b-macos-ux-resilience"), names.indexOf("phase7-hygiene") - 1);

  const off = parseSoakArgs(["--second-site", "none"]);
  assert.equal(off.dualSite, false);
  assert.equal(suiteProfile("STANDARD").label, "standard");
  assert.equal(suiteProfile("nonsense").label, "comprehensive");
});

test("dual-site MCP targets and mapping prompts cover both real sites", () => {
  const targets = mappingTargets({
    site: "https://openlibrary.org",
    secondSite: "https://hn.algolia.com",
    dualSite: true,
  });
  assert.deepEqual(
    targets.map((target) => target.host),
    ["openlibrary.org", "hn.algolia.com"],
  );
  assert.equal(mappingTargets({ site: "https://openlibrary.org", dualSite: false }).length, 1);
  assert.equal(
    mappingTargets({
      site: "https://openlibrary.org",
      secondSite: "https://openlibrary.org/search",
      dualSite: true,
    }).length,
    1,
  );
  assert.ok(buildMappingPrompt("https://hn.algolia.com", "hn.algolia.com").includes("query=dune"));
  assert.ok(
    buildMappingPrompt("https://en.wikipedia.org", "en.wikipedia.org").includes(
      "w/rest.php/v1/search/title",
    ),
  );
  assert.ok(
    buildMappingPrompt("https://huggingface.co", "huggingface.co").includes("api/quicksearch"),
  );
  const generic = buildMappingPrompt("https://example.org", "example.org");
  assert.match(generic, /site's own search box/);
  assert.doesNotMatch(generic, /search\.json\?q=dune/);

  const refs = extractRefs({
    content: [
      {
        type: "text",
        text: JSON.stringify([
          "hn.algolia.com/api/v1/search · read · Search Hacker News",
          "hn.algolia.com/api/v1/items · read · Read one item",
        ]),
      },
    ],
  });
  assert.deepEqual(refs, ["hn.algolia.com/api/v1/search", "hn.algolia.com/api/v1/items"]);
  assert.deepEqual(extractRefs({ content: [{ text: "no refs here" }] }), []);

  const brief = buildQaBrief({
    site: "https://openlibrary.org",
    secondSite: "https://hn.algolia.com",
    model: "google/gemini-4-hydrogen",
    thinking: "medium",
    phaseSummary: [],
    screenshots: [],
    grid: "/tmp/mac-soak-grid.png",
    uiGrid: "/tmp/mac-soak-ui-grid.png",
    sitesGrid: "/tmp/mac-soak-sites-grid.png",
    outDir: "/tmp/soak",
  });
  assert.ok(brief.includes("https://hn.algolia.com"));
  assert.ok(brief.includes("mac-soak-ui-grid.png"));
  assert.ok(brief.includes("mac-soak-sites-grid.png"));
});

test("private QA streams live outside the artifact folder and are redacted", () => {
  const dir = privateQaDir({});
  assert.ok(dir.endsWith("mac-soak-private"));
  assert.equal(dir.includes("mac-soak-artifacts"), false);
  assert.equal(privateQaDir({ GRAFT_SOAK_PRIVATE_DIR: "/tmp/custom-qa" }), "/tmp/custom-qa");
  const env = { GEMINI_API_KEY: "gemini-literal-secret-value-987654" };
  const safe = redactForArtifacts("key=gemini-literal-secret-value-987654", env);
  assert.equal(safe.includes("gemini-literal-secret-value-987654"), false);
  assert.ok(safe.includes("[REDACTED:literal-secret]"));
  assert.deepEqual(collectLiteralSecrets(env), ["gemini-literal-secret-value-987654"]);
});

test("dry-run writes dual-site proof and the standard suite skips the macOS phase", async () => {
  const full = await mkdtemp(join(tmpdir(), "mac-soak-full-"));
  const standard = await mkdtemp(join(tmpdir(), "mac-soak-standard-"));
  try {
    const summary = await runMacSoak(["--out", full, "--dry-run", "--qa", "false"]);
    assert.equal(summary.suite, "comprehensive");
    assert.equal(summary.secondSite, "https://hn.algolia.com");
    assert.equal(summary.phases.length, 9);
    const proof = JSON.parse(await readFile(join(full, "mcp-proof.json"), "utf8"));
    assert.deepEqual(proof.sites, ["https://openlibrary.org", "https://hn.algolia.com"]);
    assert.equal(proof.secondSite, "https://hn.algolia.com");

    const quick = await runMacSoak([
      "--out",
      standard,
      "--dry-run",
      "--suite",
      "standard",
      "--qa",
      "false",
    ]);
    assert.equal(quick.suite, "standard");
    assert.equal(quick.phases.length, 8);
    assert.equal(
      quick.phases.some((phase) => phase.name === "phase6b-macos-ux-resilience"),
      false,
    );
    const quickProof = JSON.parse(await readFile(join(standard, "mcp-proof.json"), "utf8"));
    assert.equal(quickProof.secondSite, null);
    const report = await readFile(join(standard, "mac-soak-report.md"), "utf8");
    assert.ok(report.includes("Suite: `standard`"));
  } finally {
    await rm(full, { recursive: true, force: true });
    await rm(standard, { recursive: true, force: true });
  }
});

test("comprehensive workflow and source guards keep uploads clean", async () => {
  const yml = await readFile(join(REPO_ROOT, ".github", "workflows", "mac-soak.yml"), "utf8");
  assert.match(yml, /timeout-minutes:\s*90/);
  assert.match(yml, /suite:/);
  assert.match(yml, /default:\s*comprehensive/);
  assert.match(yml, /second_mcp_site/);
  assert.match(yml, /default:\s*https:\/\/hn\.algolia\.com/);
  assert.match(yml, /--suite/);
  assert.match(yml, /--second-site/);
  const cleanup = yml.slice(
    yml.indexOf("Clean up temporary auth"),
    yml.indexOf("Pre-upload leak guard"),
  );
  assert.match(cleanup, /if:\s*always\(\)/);
  assert.ok(cleanup.includes("mac-soak-private"));

  const opencode = await readFile(
    join(REPO_ROOT, "scripts", "mac-soak", "opencode-run.mjs"),
    "utf8",
  );
  assert.ok(opencode.includes("privateQaDir()"));
  assert.equal(opencode.includes('join(outDir, "qa-opencode.jsonl")'), false);
  const qa = await readFile(join(REPO_ROOT, "scripts", "mac-soak", "phase-qa.mjs"), "utf8");
  assert.ok(qa.includes("redactForArtifacts"));
});

test("rung-0 prefers a real search read and its declared defaults", () => {
  const chosen = pickReadOperation({
    operations: [
      {
        id: "cirrusConfigDump",
        method: "GET",
        path: "/w/api.php",
        inputs: ["format", "formatversion", "prop"],
        role: "read",
        capabilities: [],
      },
      {
        id: "searchTitle",
        method: "GET",
        path: "/w/rest.php/v1/search/title",
        inputs: ["q", "limit"],
        defaults: { q: "dune", limit: "10" },
        examples: { q: "dune" },
        role: "read",
        capabilities: ["search"],
      },
      {
        id: "deleteItem",
        method: "DELETE",
        path: "/api/items/{id}",
        inputs: ["id"],
        role: "action",
        capabilities: ["write"],
      },
    ],
  });
  assert.equal(chosen?.id, "searchTitle");
  assert.deepEqual(chosen?.params, { q: "dune", limit: "10" });
  assert.equal(pickReadOperation({ operations: [] }), undefined);
});

test("rung-0 fills a declared search word, and a find's defaults, without guessing", () => {
  const fallback = pickReadOperation({
    operations: [
      {
        id: "quicksearch",
        method: "GET",
        path: "/api/quicksearch",
        inputs: ["type", "q"],
        role: "read",
        capabilities: [],
      },
    ],
  });
  assert.equal(fallback?.id, "quicksearch");
  assert.deepEqual(fallback?.params, { q: "dune" });
  assert.deepEqual(
    defaultParamsFromFind({
      content: [
        {
          type: "text",
          text: "Pass the listed inputs by name.\n- q: required, e.g. dune\n- limit: optional, defaults to 10",
        },
      ],
    }),
    { q: "dune", limit: "10" },
  );
  assert.deepEqual(defaultParamsFromFind({ content: [{ text: "no inputs here" }] }), {});
});

test("a continued cursor-box chat counts as the started turn", () => {
  const before = chatStates([
    { chatId: "a", updatedAt: "2026-12-02T10:00:00.000Z", status: "ready" },
  ]);
  assert.equal(
    startedSince([{ chatId: "a", updatedAt: "2026-12-02T10:01:00.000Z", status: "ready" }], before)
      ?.chatId,
    "a",
  );
  assert.equal(
    startedSince([{ chatId: "b", updatedAt: "2026-12-02T10:01:00.000Z", status: "ready" }], before)
      ?.chatId,
    "b",
  );
  assert.equal(
    startedSince([{ chatId: "a", updatedAt: "2026-12-02T10:00:00.000Z", status: "ready" }], before),
    undefined,
  );
});

test("the real-site visit reads page.url() synchronously and always closes its tab", () => {
  const cell = visitCellCode("https://example.com", "site-example.png");
  assert.match(cell, /String\(page\.url\(\) \?\? ""\)/);
  assert.doesNotMatch(cell, /page\.url\(\)\.catch/);
  assert.match(cell, /finally \{/);
  assert.match(cell, /await page\.close\(\)/);
});
