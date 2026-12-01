import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "./cli-exec.mjs";
import { runFeaturesPhase } from "./phase-features.mjs";
import { runHealthPhase } from "./phase-health.mjs";
import { runKeychainPhase } from "./phase-keychain.mjs";
import { runMcpPhase } from "./phase-mcp.mjs";
import { renderSoakReport, runQaAndSpendPhase } from "./phase-qa.mjs";
import { runUiPhase } from "./phase-ui.mjs";
import { aggregateSpend } from "./spend.mjs";

const FLAG_MAP = {
  "--out": "outDir",
  "--model": "model",
  "--thinking": "thinking",
  "--site": "site",
  "--qa": "qaRaw",
  "--chrome": "chromePath",
  "--profile": "profileDir",
  "--extension": "extensionDir",
  "--cdp-port": "cdpPort",
};

export function parseSoakArgs(argv) {
  const opts = {
    outDir: resolve("mac-soak-artifacts"),
    model: "google/gemini-4-hydrogen",
    thinking: "medium",
    site: "https://openlibrary.org",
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

async function runDryPlan(ctx) {
  const names = [
    "phase1-health",
    "phase2-ui-stop-recovery",
    "phase3-keychain",
    "phase4-site-mcp",
    "phase5-features-hygiene",
  ];
  const phases = names.map((name) => ({
    name,
    ok: true,
    durationMs: 0,
    detail: { ok: true, dryRun: true },
  }));
  const mcpProof = {
    dryRun: true,
    site: ctx.site,
    stdio: { ok: true },
    streamableHttp: { ok: true, unauthStatus: 401 },
  };
  await writeFile(
    join(ctx.outDir, "mcp-proof.json"),
    `${JSON.stringify(mcpProof, null, 2)}\n`,
    "utf8",
  );
  const spend = aggregateSpend({
    chatResults: [
      { model: ctx.model, usage: { turns: 1, input: 1000, cacheRead: 200, output: 100 } },
    ],
    qaCalls: [],
  });
  await writeFile(join(ctx.outDir, "spend.json"), `${JSON.stringify(spend, null, 2)}\n`, "utf8");
  const qaAudit = ctx.qa
    ? { ok: true, dryRun: true, critique: { overallPass: true, summary: "Dry run" } }
    : null;
  if (qaAudit) {
    await writeFile(
      join(ctx.outDir, "qa-audit.json"),
      `${JSON.stringify(qaAudit, null, 2)}\n`,
      "utf8",
    );
  }
  return { phases, spend, qaAudit };
}

function livePhaseTable(ctx) {
  return [
    { name: "phase1-health", timeoutMs: 90_000, run: () => runHealthPhase(ctx) },
    { name: "phase2-ui-stop-recovery", timeoutMs: 420_000, run: () => runUiPhase(ctx) },
    { name: "phase3-keychain", timeoutMs: 90_000, run: () => runKeychainPhase(ctx) },
    { name: "phase4-site-mcp", timeoutMs: 540_000, run: () => runMcpPhase(ctx) },
    { name: "phase5-features-hygiene", timeoutMs: 180_000, run: () => runFeaturesPhase(ctx) },
  ];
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

function recordOutcome(phases, allChatResults, outcome) {
  phases.push(outcome);
  const chats = outcome.detail?.chatResults;
  if (Array.isArray(chats)) allChatResults.push(...chats);
}

async function runLivePlan(ctx, customPhases) {
  const browser = await maybeLaunchBrowser(ctx);
  const phases = [];
  const allChatResults = [];
  try {
    for (const step of customPhases ?? livePhaseTable(ctx)) {
      recordOutcome(
        phases,
        allChatResults,
        await runWithTimeout(step.name, step.timeoutMs, step.run),
      );
    }
    const qaRes = await runWithTimeout("phase6-qa-spend", 180_000, () =>
      runQaAndSpendPhase(ctx, phases, allChatResults),
    );
    phases.push({
      name: qaRes.name,
      ok: qaRes.ok,
      durationMs: qaRes.durationMs,
      error: qaRes.error,
    });
    const spend = qaRes.detail?.spend ?? aggregateSpend({ chatResults: allChatResults });
    return { phases, spend, qaAudit: qaRes.detail?.qaAudit ?? null };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

export async function runMacSoak(argv = process.argv.slice(2), overrides = {}) {
  const ctx = parseSoakArgs(argv);
  await mkdir(join(ctx.outDir, "screenshots"), { recursive: true });
  const outcome = ctx.dryRun ? await runDryPlan(ctx) : await runLivePlan(ctx, overrides.phases);
  const ok = outcome.phases.every((p) => p.ok);
  const summary = {
    ok,
    mode: ctx.dryRun ? "dry-run" : "live",
    model: ctx.model,
    thinking: ctx.thinking,
    site: ctx.site,
    phases: outcome.phases,
    spend: outcome.spend,
  };
  await writeFile(
    join(ctx.outDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    "utf8",
  );
  const report = renderSoakReport({
    ctx,
    phases: outcome.phases,
    spend: outcome.spend,
    qaAudit: outcome.qaAudit,
  });
  await writeFile(join(ctx.outDir, "mac-soak-report.md"), report, "utf8");
  return summary;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const summary = await runMacSoak();
  process.stdout.write(
    `${JSON.stringify({ ok: summary.ok, mode: summary.mode, totalUsd: summary.spend.total.costUsd, totalInr: summary.spend.total.costInr })}\n`,
  );
  if (!summary.ok) process.exitCode = 1;
}
