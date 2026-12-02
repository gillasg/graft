import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "./cli-exec.mjs";
import { buildFilmstrip } from "./filmstrip.mjs";
import { listTabCount, tabDelta } from "./graft-tabs.mjs";
import { redactForArtifacts } from "./leak-guard.mjs";
import { runBrowserPhase } from "./phase-browser.mjs";
import { runFeaturesPhase } from "./phase-features.mjs";
import { runHealthPhase } from "./phase-health.mjs";
import { runHygienePhase } from "./phase-hygiene.mjs";
import { runMacosUxPhase } from "./phase-macos-ux.mjs";
import { runMcpPhase } from "./phase-mcp.mjs";
import { renderSoakReport, runQaAndSpendPhase } from "./phase-qa.mjs";
import { runRealSitesPhase } from "./phase-real-sites.mjs";
import { runUiPhase } from "./phase-ui.mjs";
import { aggregateSpend } from "./spend.mjs";

export const DEFAULT_QA_MODEL = "opencode-go/deepseek-v4.1-flash#high";
export const DEFAULT_SITE = "https://openlibrary.org";
export const DEFAULT_SECOND_SITE = "https://hn.algolia.com";

/** `standard` is the fast triage run; `comprehensive` is the Apple Silicon quality bar. */
export const SUITE_PROFILES = {
  standard: { label: "standard", siteLimit: 13, macosUx: false, dualSite: false },
  comprehensive: { label: "comprehensive", siteLimit: 22, macosUx: true, dualSite: true },
};

export function suiteProfile(value) {
  return SUITE_PROFILES[String(value ?? "").toLowerCase()] ?? SUITE_PROFILES.comprehensive;
}

const FLAG_MAP = {
  "--out": "outDir",
  "--model": "model",
  "--thinking": "thinking",
  "--site": "site",
  "--second-site": "secondSite",
  "--suite": "suite",
  "--qa": "qaRaw",
  "--qa-model": "qaModel",
  "--opencode": "opencodeBin",
  "--chrome": "chromePath",
  "--profile": "profileDir",
  "--extension": "extensionDir",
  "--cdp-port": "cdpPort",
};

const OFF_VALUES = new Set(["none", "false", "off", ""]);

export function parseSoakArgs(argv) {
  const opts = {
    outDir: resolve("mac-soak-artifacts"),
    model: "google/gemini-4-hydrogen",
    thinking: "medium",
    qaModel: DEFAULT_QA_MODEL,
    opencodeBin: process.env.OPENCODE_BIN || "opencode",
    /** The focused QA pass: ~5 minutes of inspection plus its verdict, not a 12-minute tour. */
    qaTimeoutMs: 420_000,
    site: DEFAULT_SITE,
    secondSite: DEFAULT_SECOND_SITE,
    suite: "comprehensive",
    qa: true,
    dryRun: false,
    cdpPort: 9222,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    const key = FLAG_MAP[arg];
    if (key && argv[i + 1]) opts[key] = argv[++i];
  }
  if (opts.qaRaw !== undefined) opts.qa = opts.qaRaw !== "false" && opts.qaRaw !== "0";
  const profile = suiteProfile(opts.suite);
  opts.suite = profile.label;
  opts.siteLimit = profile.siteLimit;
  opts.macosUx = profile.macosUx;
  opts.dualSite = profile.dualSite && !OFF_VALUES.has(String(opts.secondSite).toLowerCase());
  opts.cdpPort = Number(opts.cdpPort) || 9222;
  opts.outDir = resolve(String(opts.outDir));
  return opts;
}

async function runWithTimeout(name, timeoutMs, fn) {
  const started = Date.now();
  let timer;
  try {
    const result = await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
    return { name, ok: Boolean(result?.ok), durationMs: Date.now() - started, detail: result };
  } catch (error) {
    return {
      name,
      ok: false,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

const DRY_PHASES = [
  "phase1-health-daemon",
  "phase2-cursor-box",
  "phase3-browser-capabilities",
  "phase4-site-abilities-mcp",
  "phase5-boosts-watchers-record-keychain",
  "phase6-real-big-sites",
  "phase7-hygiene",
  "phase8-filmstrip",
];

export function dryPhaseNames(ctx) {
  const names = [...DRY_PHASES];
  if (ctx.macosUx) names.splice(names.indexOf("phase7-hygiene"), 0, "phase6b-macos-ux-resilience");
  return names;
}

function dryMcpProof(ctx) {
  const sites = [ctx.site, ...(ctx.dualSite ? [ctx.secondSite] : [])];
  return {
    dryRun: true,
    site: ctx.site,
    secondSite: ctx.dualSite ? ctx.secondSite : null,
    sites,
    stdio: { ok: true, sites: sites.length },
    streamableHttp: { ok: true, unauthStatus: 401 },
    abilitiesTest: { ok: true },
    rungZero: { ok: true, modelCalls: 0 },
    openapi: { ok: true, pathCount: 2 },
  };
}

function dryDetail(name) {
  if (name === "phase8-filmstrip" || name === "phase6b-macos-ux-resilience") {
    return { ok: true, dryRun: true, skipped: true, reason: "dry-run" };
  }
  return { ok: true, dryRun: true };
}

async function runDryPlan(ctx) {
  const phases = dryPhaseNames(ctx).map((name) => ({
    name,
    ok: true,
    durationMs: 0,
    detail: dryDetail(name),
  }));
  await writeFile(
    join(ctx.outDir, "mcp-proof.json"),
    redactForArtifacts(`${JSON.stringify(dryMcpProof(ctx), null, 2)}\n`),
    "utf8",
  );
  const spend = aggregateSpend({
    chatResults: [
      { model: ctx.model, usage: { turns: 1, input: 1000, cacheRead: 200, output: 100 } },
    ],
  });
  await writeFile(join(ctx.outDir, "spend.json"), `${JSON.stringify(spend, null, 2)}\n`, "utf8");
  const hygiene = {
    ok: true,
    dryRun: true,
    daemon: { soak: { newBlocks: 0, newTotalMs: 0, newMaxMs: 0 } },
    tabs: { leakedTabs: 0 },
    bookmarks: { duplicates: 0 },
  };
  const qaAudit = ctx.qa
    ? {
        ok: true,
        dryRun: true,
        driver: { model: ctx.qaModel, usage: { input: 0, cacheRead: 0, output: 0 } },
        critique: {
          overallPass: true,
          summary: "Dry run",
          findings: [{ level: "P2", area: "qa", finding: "dry run", followUp: "none" }],
          visionFindings: [],
        },
      }
    : null;
  if (qaAudit) {
    await writeFile(
      join(ctx.outDir, "qa-audit.json"),
      `${JSON.stringify(qaAudit, null, 2)}\n`,
      "utf8",
    );
  }
  return { phases, spend, qaAudit, hygiene };
}

function livePhaseTable(ctx) {
  const table = [
    { name: "phase1-health-daemon", timeoutMs: 120_000, run: () => runHealthPhase(ctx) },
    { name: "phase2-cursor-box", timeoutMs: 600_000, run: () => runUiPhase(ctx) },
    { name: "phase3-browser-capabilities", timeoutMs: 360_000, run: () => runBrowserPhase(ctx) },
    { name: "phase4-site-abilities-mcp", timeoutMs: 960_000, run: () => runMcpPhase(ctx) },
    {
      name: "phase5-boosts-watchers-record-keychain",
      timeoutMs: 300_000,
      run: () => runFeaturesPhase(ctx),
    },
    { name: "phase6-real-big-sites", timeoutMs: 1_080_000, run: () => runRealSitesPhase(ctx) },
    { name: "phase7-hygiene", timeoutMs: 120_000, run: () => runHygienePhase(ctx) },
    {
      name: "phase8-filmstrip",
      timeoutMs: 240_000,
      run: () => buildFilmstrip({ outDir: ctx.outDir, cdpPort: ctx.cdpPort }),
    },
  ];
  if (ctx.macosUx) {
    table.splice(6, 0, {
      name: "phase6b-macos-ux-resilience",
      timeoutMs: 780_000,
      run: () => runMacosUxPhase(ctx),
    });
  }
  return table;
}

async function maybeLaunchBrowser(ctx) {
  if (!ctx.chromePath || !ctx.extensionDir || !ctx.profileDir) return undefined;
  return launchChrome({
    chromePath: ctx.chromePath,
    extensionDir: ctx.extensionDir,
    profileDir: ctx.profileDir,
    cdpPort: ctx.cdpPort,
    logPath: join(ctx.outDir, "chrome.log"),
  });
}

function captureBaselines(ctx, outcome) {
  if (outcome.name === "phase1-health-daemon" && outcome.detail) {
    ctx.daemonBefore = outcome.detail.daemon;
    ctx.tabBaseline = outcome.detail.tabBaseline;
  }
}

/**
 * Tabs added by this phase, measured on both sides of it. The end-of-soak total says a leak
 * exists; this says which phase left it. A daemon that is not answering is asked twice, then
 * left alone: each unanswered probe costs seconds.
 */
async function tabSnapshot(ctx) {
  if (ctx.tabProbeDown) return undefined;
  const count = await listTabCount().catch(() => undefined);
  if (count?.ok) {
    ctx.tabProbeMisses = 0;
    return count;
  }
  ctx.tabProbeMisses = (ctx.tabProbeMisses ?? 0) + 1;
  if (ctx.tabProbeMisses >= 2) ctx.tabProbeDown = true;
  return undefined;
}

async function runLivePlan(ctx, overrides = {}) {
  const launch = overrides.launchBrowser ?? maybeLaunchBrowser;
  const browser = await launch(ctx);
  const phases = [];
  // Shared with the crash writer, so a throw before the last phase still reports the ones run.
  ctx.phases = phases;
  const allChatResults = [];
  let hygiene;
  try {
    for (const step of overrides.phases ?? livePhaseTable(ctx)) {
      const tabsBefore = await tabSnapshot(ctx);
      const outcome = await runWithTimeout(step.name, step.timeoutMs, step.run);
      outcome.tabs = tabDelta(tabsBefore, await tabSnapshot(ctx));
      phases.push(outcome);
      captureBaselines(ctx, outcome);
      if (Array.isArray(outcome.detail?.chatResults))
        allChatResults.push(...outcome.detail.chatResults);
      if (outcome.name === "phase7-hygiene") hygiene = outcome.detail;
    }
    const qaRes = await runQaAndSpendPhase(ctx, phases, allChatResults, hygiene);
    phases.push({
      name: "phase9-qa-spend",
      ok: qaRes.ok,
      durationMs: 0,
      error: qaRes.qaAudit?.error,
    });
    return { phases, spend: qaRes.spend, qaAudit: qaRes.qaAudit, hygiene };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

function errorStack(error) {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

/**
 * Even a crash before phase one leaves diagnostics behind: crash.log carries the full stack and
 * a partial report names the crash, so the artifact upload never finds an empty directory.
 */
export async function writeCrashArtifacts(ctx, error) {
  const stack = errorStack(error);
  const phases = Array.isArray(ctx.phases) ? ctx.phases : [];
  const spend = aggregateSpend({});
  const summary = {
    ok: false,
    crashed: true,
    mode: ctx.dryRun ? "dry-run" : "live",
    suite: ctx.suite,
    model: ctx.model,
    thinking: ctx.thinking,
    qaModel: ctx.qaModel,
    site: ctx.site,
    secondSite: ctx.dualSite ? ctx.secondSite : null,
    phases,
    spend,
    hygiene: null,
    error: stack.split("\n")[0],
  };
  await mkdir(ctx.outDir, { recursive: true }).catch(() => undefined);
  await writeFile(join(ctx.outDir, "crash.log"), `${new Date().toISOString()}\n${stack}\n`, "utf8");
  await writeFile(
    join(ctx.outDir, "summary.json"),
    redactForArtifacts(`${JSON.stringify(summary, null, 2)}\n`),
    "utf8",
  );
  const report = renderSoakReport({
    ctx,
    phases,
    spend,
    qaAudit: null,
    hygiene: null,
    crash: stack,
  });
  await writeFile(join(ctx.outDir, "mac-soak-report.md"), redactForArtifacts(report), "utf8");
  return summary;
}

export async function runMacSoak(argv = process.argv.slice(2), overrides = {}) {
  const ctx = parseSoakArgs(argv);
  try {
    await mkdir(join(ctx.outDir, "screenshots"), { recursive: true });
    const outcome = ctx.dryRun ? await runDryPlan(ctx) : await runLivePlan(ctx, overrides);
    const ok = outcome.phases.every((phase) => phase.ok);
    const summary = {
      ok,
      mode: ctx.dryRun ? "dry-run" : "live",
      suite: ctx.suite,
      model: ctx.model,
      thinking: ctx.thinking,
      qaModel: ctx.qaModel,
      site: ctx.site,
      secondSite: ctx.dualSite ? ctx.secondSite : null,
      siteLimit: ctx.siteLimit,
      phases: outcome.phases,
      spend: outcome.spend,
      hygiene: outcome.hygiene,
    };
    await writeFile(
      join(ctx.outDir, "summary.json"),
      redactForArtifacts(`${JSON.stringify(summary, null, 2)}\n`),
      "utf8",
    );
    const report = renderSoakReport({
      ctx,
      phases: outcome.phases,
      spend: outcome.spend,
      qaAudit: outcome.qaAudit,
      hygiene: outcome.hygiene,
    });
    await writeFile(join(ctx.outDir, "mac-soak-report.md"), redactForArtifacts(report), "utf8");
    return summary;
  } catch (error) {
    await writeCrashArtifacts(ctx, error).catch(() => undefined);
    throw error;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  try {
    const summary = await runMacSoak();
    process.stdout.write(
      `${JSON.stringify({ ok: summary.ok, mode: summary.mode, suite: summary.suite, totalUsd: summary.spend.total.costUsd, totalInr: summary.spend.total.costInr })}\n`,
    );
    if (!summary.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`mac soak stopped: ${errorStack(error)}\n`);
    process.exitCode = 1;
  }
}
