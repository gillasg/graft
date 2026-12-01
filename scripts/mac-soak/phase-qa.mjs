import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { graftDataDir } from "./graft-paths.mjs";
import { execAsync } from "./cli-exec.mjs";
import { runOpencodeQa } from "./opencode-run.mjs";
import { buildQaBrief } from "./qa-brief.mjs";
import { aggregateSpend, formatSpendMarkdown } from "./spend.mjs";

const MAX_SHOTS = 24;
const GRID_FILE = "mac-soak-grid.png";

async function readToolUsageLedger() {
  const path = join(graftDataDir(), "tool-usage.jsonl");
  if (!existsSync(path)) return [];
  const raw = await readFile(path, "utf8").catch(() => "");
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Ignore malformed trailing line.
    }
  }
  return entries;
}

async function collectScreenshots(outDir) {
  const dir = join(outDir, "screenshots");
  const files = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".png"));
  const grid = files.filter((name) => name === GRID_FILE);
  const screens = files.filter((name) => name !== GRID_FILE && !name.endsWith("-cdp.png")).sort();
  const twins = files.filter((name) => name !== GRID_FILE && name.endsWith("-cdp.png")).sort();
  return [...grid, ...screens, ...twins].slice(0, MAX_SHOTS).map((name) => join(dir, name));
}

function phaseSummary(phases) {
  return phases.map((phase) => ({
    name: phase.name,
    ok: phase.ok,
    durationMs: phase.durationMs,
    error: phase.error ? String(phase.error).slice(0, 200) : undefined,
  }));
}

function severityRows(critique) {
  const findings = Array.isArray(critique?.findings) ? critique.findings : [];
  const rows = findings.map((item) => ({
    level: String(item.level ?? "P2").toUpperCase(),
    area: String(item.area ?? "general"),
    finding: String(item.finding ?? ""),
    followUp: String(item.followUp ?? ""),
  }));
  const order = { P0: 0, P1: 1, P2: 2 };
  return rows.sort((left, right) => (order[left.level] ?? 3) - (order[right.level] ?? 3));
}

function visionRows(critique) {
  const items = Array.isArray(critique?.visionFindings) ? critique.visionFindings : [];
  return items.map((item) => ({
    screenshot: String(item.screenshot ?? ""),
    level: String(item.level ?? "P2").toUpperCase(),
    finding: String(item.finding ?? ""),
  }));
}

function severityTable(rows) {
  if (rows.length === 0) return ["No P0/P1/P2 findings reported."];
  const lines = ["| Level | Area | Finding | Suggested follow-up |", "| --- | --- | --- | --- |"];
  for (const row of rows) {
    lines.push(`| ${row.level} | ${row.area} | ${row.finding} | ${row.followUp} |`);
  }
  return lines;
}

function visionLines(region) {
  if (region.length === 0) return ["No visual findings reported."];
  return region.map((row) => `- ${row.level} · ${row.screenshot}: ${row.finding}`);
}

function qaSection(qaAudit) {
  if (!qaAudit) return ["## Autonomous QA", "", "QA driver was not run.", ""];
  const notRun = qaAudit.error ?? (qaAudit.skipped ? qaAudit.reason : undefined);
  if (notRun) return ["## Autonomous QA", "", `- Not run: ${notRun}`, ""];
  return [
    "## Autonomous QA (OpenCode Go)",
    "",
    `- Driver model: \`${qaAudit.driver?.model ?? "unknown"}\``,
    `- Overall pass: ${qaAudit.critique?.overallPass ?? "n/a"}`,
    `- Summary: ${qaAudit.critique?.summary ?? "n/a"}`,
    "",
    "### P0 / P1 / P2",
    "",
    ...severityTable(severityRows(qaAudit.critique)),
    "",
    "### Retina vision critique",
    "",
    ...visionLines(visionRows(qaAudit.critique)),
    "",
  ];
}

function hygieneSection(hygiene) {
  if (!hygiene) return [];
  const soak = hygiene.daemon?.soak ?? {};
  return [
    "## Hygiene",
    "",
    `- Daemon event-loop blocks added by this soak: ${soak.newBlocks ?? "n/a"} (${soak.newTotalMs ?? 0} ms total, worst ${soak.newMaxMs ?? 0} ms)`,
    `- Leaked tabs: ${hygiene.tabs?.leakedTabs ?? "n/a"}`,
    `- Duplicate bookmarks: ${hygiene.bookmarks?.duplicates ?? "n/a"}`,
    "",
  ];
}

function realSitesSection(phases) {
  const detail = phases.find((phase) => phase.name === "phase6-real-big-sites")?.detail;
  const sites = Array.isArray(detail?.sites) ? detail.sites : [];
  if (sites.length === 0) return [];
  const blocked = sites.filter((site) => site.status === "blocked");
  const acted = sites.filter((site) => site.actions?.ok);
  return [
    "## Real Big-Sites Gauntlet",
    "",
    `- Visited: ${sites.length}`,
    `- Loaded: ${sites.filter((site) => site.status === "loaded").length}`,
    `- Blocked: ${
      blocked.length
        ? blocked.map((site) => `${site.slug} (${site.blockedReason})`).join(", ")
        : "none"
    }`,
    `- Unreachable: ${detail.unreachable?.length ? detail.unreachable.join(", ") : "none"}`,
    `- Sites driven with real actions: ${acted.length}`,
    "",
  ];
}

function crashSection(crash) {
  if (!crash) return [];
  return [
    "## Crash",
    "",
    "The soak stopped before it could finish; the full stack is in `crash.log`.",
    "",
    "```",
    String(crash).trim(),
    "```",
    "",
  ];
}

export function renderSoakReport({ ctx, phases, spend, qaAudit, hygiene, crash }) {
  const gridPath = join(ctx.outDir, "screenshots", GRID_FILE);
  const lines = ["# Graft macOS Soak Report", ""];
  if (existsSync(gridPath)) {
    lines.push(
      "![Mac soak contact sheet](screenshots/mac-soak-grid.png)",
      "",
      `- Contact sheet: \`${gridPath}\``,
      "",
    );
  }
  lines.push(
    `- Product model: \`${ctx.model}\` (thinking: \`${ctx.thinking}\`)`,
    `- QA driver: \`${ctx.qaModel}\`${ctx.qa ? "" : " (not run)"}`,
    `- Fresh MCP site: ${ctx.site}`,
    "",
  );
  for (const line of crashSection(crash)) lines.push(line);
  lines.push("## Phase Summary", "", "| Phase | Status | Duration (s) |", "| --- | --- | ---: |");
  for (const phase of phases) {
    lines.push(
      `| ${phase.name} | ${phase.ok ? "PASS" : "FAIL"} | ${(phase.durationMs / 1000).toFixed(1)} |`,
    );
  }
  lines.push("");
  for (const line of realSitesSection(phases)) lines.push(line);
  for (const line of hygieneSection(hygiene)) lines.push(line);
  for (const line of qaSection(qaAudit)) lines.push(line);
  lines.push("## Graft Spend (Gemini Hydrogen only)", "", formatSpendMarkdown(spend), "");
  if (qaAudit?.driver?.usage) {
    const usage = qaAudit.driver.usage;
    lines.push(
      `OpenCode Go QA driver usage (not Graft spend): ${usage.input} input, ${usage.cacheRead} cached, ${usage.output} output tokens.`,
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

async function driverAvailable(bin) {
  const res = await execAsync(bin, ["--version"], { timeoutMs: 30_000 }).catch((error) => ({
    code: 1,
    stderr: String(error),
  }));
  return { ok: res.code === 0, detail: res.stdout?.trim() ?? "" };
}

async function runQaDriver(ctx, phases, shots) {
  if (!shots.length) return { ok: false, skipped: true, reason: "no-screenshots" };
  const driver = await driverAvailable(ctx.opencodeBin);
  if (!driver.ok) {
    return {
      ok: false,
      error: `OpenCode QA driver is not runnable (${ctx.opencodeBin})`,
      skipped: true,
    };
  }
  const grid = join(ctx.outDir, "screenshots", GRID_FILE);
  const prompt = buildQaBrief({
    site: ctx.site,
    model: ctx.model,
    thinking: ctx.thinking,
    phaseSummary: phaseSummary(phases),
    screenshots: shots,
    grid: existsSync(grid) ? grid : null,
    outDir: ctx.outDir,
  });
  const result = await runOpencodeQa({
    model: ctx.qaModel,
    prompt,
    files: shots,
    timeoutMs: ctx.qaTimeoutMs,
    bin: ctx.opencodeBin,
    outDir: ctx.outDir,
  });
  return {
    ok: result.ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    error: result.ok ? undefined : result.stderr || "OpenCode QA produced no answer",
    driver: {
      model: ctx.qaModel,
      sessionID: result.sessionID,
      steps: result.steps,
      usage: result.usage,
    },
    critique: result.critique ?? null,
    screenshots: shots.map((path) => path.split("/").at(-1)),
  };
}

export async function runQaAndSpendPhase(ctx, phases, allChatResults, hygiene) {
  let qaAudit = null;
  if (ctx.qa) {
    const shots = await collectScreenshots(ctx.outDir);
    qaAudit = await runQaDriver(ctx, phases, shots);
    if (qaAudit.ok && !qaAudit.critique) {
      qaAudit.ok = false;
      qaAudit.error = "OpenCode QA answer had no parseable JSON critique";
    }
    await writeFile(
      join(ctx.outDir, "qa-audit.json"),
      `${JSON.stringify(qaAudit, null, 2)}\n`,
      "utf8",
    );
  }
  const toolUsageEntries = await readToolUsageLedger();
  const spend = aggregateSpend({ chatResults: allChatResults, toolUsageEntries });
  await writeFile(join(ctx.outDir, "spend.json"), `${JSON.stringify(spend, null, 2)}\n`, "utf8");
  const ok = !ctx.qa || Boolean(qaAudit?.ok);
  return { ok, qaAudit, spend, hygiene };
}
