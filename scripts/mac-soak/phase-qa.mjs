import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { graftDataDir } from "./graft-paths.mjs";
import { execAsync } from "./cli-exec.mjs";
import { GRID_FILES, SITES_GRID_FILE, UI_GRID_FILE } from "./filmstrip.mjs";
import { redactForArtifacts } from "./leak-guard.mjs";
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
  const grids = new Set(GRID_FILES);
  const grid = files.filter((name) => name === GRID_FILE);
  const otherGrids = GRID_FILES.filter((name) => name !== GRID_FILE && files.includes(name));
  const screens = files.filter((name) => !grids.has(name) && !name.endsWith("-cdp.png")).sort();
  const twins = files.filter((name) => !grids.has(name) && name.endsWith("-cdp.png")).sort();
  return [...grid, ...otherGrids, ...screens, ...twins]
    .slice(0, MAX_SHOTS)
    .map((name) => join(dir, name));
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

function blockedLine(blocked) {
  if (blocked.length === 0) return "- Blocked: none";
  const names = blocked.map((site) => `${site.slug} (${site.blockedReason})`).join(", ");
  return `- Blocked: ${names}`;
}

function unreachableLine(unreachable) {
  return `- Unreachable: ${unreachable?.length ? unreachable.join(", ") : "none"}`;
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
    `- Visited: ${sites.length} (${detail.summary?.loaded ?? 0} loaded, ${detail.summary?.blocked ?? 0} honestly blocked, ${detail.summary?.unreachable ?? 0} unreachable)`,
    blockedLine(blocked),
    unreachableLine(detail.unreachable),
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

function gridSection(outDir) {
  const dir = join(outDir, "screenshots");
  const overview = join(dir, GRID_FILE);
  if (!existsSync(overview)) return [];
  const lines = [
    "![Mac soak contact sheet](screenshots/mac-soak-grid.png)",
    "",
    `- Contact sheet: \`${overview}\``,
  ];
  for (const [label, file] of [
    ["UI/UX contact sheet", UI_GRID_FILE],
    ["Real-world sites contact sheet", SITES_GRID_FILE],
  ]) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    lines.push(`- ${label}: \`${path}\``);
    lines.push("", `![${label}](screenshots/${file})`);
  }
  lines.push("");
  return lines;
}

function contextSection(ctx) {
  const uxMode = ctx.macosUx ? "on" : "off";
  const qaMode = ctx.qa ? "" : " (not run)";
  const secondSite = ctx.dualSite ? ctx.secondSite : "(dual-site proof off)";
  return [
    `- Suite: \`${ctx.suite ?? "comprehensive"}\` (${ctx.siteLimit ?? "all"} real sites, macOS UX ${uxMode})`,
    `- Product model: \`${ctx.model}\` (thinking: \`${ctx.thinking}\`)`,
    `- QA driver: \`${ctx.qaModel}\`${qaMode}`,
    `- Fresh MCP site: ${ctx.site}`,
    `- Second MCP site: ${secondSite}`,
    "",
  ];
}

function phaseTable(phases) {
  const lines = [
    "## Phase Summary",
    "",
    "| Phase | Status | Duration (s) |",
    "| --- | --- | ---: |",
  ];
  for (const phase of phases) {
    lines.push(
      `| ${phase.name} | ${phase.ok ? "PASS" : "FAIL"} | ${(phase.durationMs / 1000).toFixed(1)} |`,
    );
  }
  return [...lines, ""];
}

function driverUsageLines(qaAudit) {
  if (!qaAudit?.driver?.usage) return [];
  const usage = qaAudit.driver.usage;
  return [
    `OpenCode Go QA driver usage (not Graft spend): ${usage.input} input, ${usage.cacheRead} cached, ${usage.output} output tokens.`,
    "",
  ];
}

export function renderSoakReport({ ctx, phases, spend, qaAudit, hygiene, crash }) {
  const lines = [
    "# Graft macOS Soak Report",
    "",
    ...gridSection(ctx.outDir),
    ...contextSection(ctx),
  ];
  for (const line of crashSection(crash)) lines.push(line);
  for (const line of phaseTable(phases)) lines.push(line);
  for (const line of realSitesSection(phases)) lines.push(line);
  for (const line of hygieneSection(hygiene)) lines.push(line);
  for (const line of qaSection(qaAudit)) lines.push(line);
  lines.push("## Graft Spend (Gemini Hydrogen only)", "", formatSpendMarkdown(spend), "");
  for (const line of driverUsageLines(qaAudit)) lines.push(line);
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
  const uiGrid = join(ctx.outDir, "screenshots", UI_GRID_FILE);
  const sitesGrid = join(ctx.outDir, "screenshots", SITES_GRID_FILE);
  const prompt = buildQaBrief({
    site: ctx.site,
    secondSite: ctx.dualSite ? ctx.secondSite : null,
    model: ctx.model,
    thinking: ctx.thinking,
    phaseSummary: phaseSummary(phases),
    screenshots: shots,
    grid: existsSync(grid) ? grid : null,
    uiGrid: existsSync(uiGrid) ? uiGrid : null,
    sitesGrid: existsSync(sitesGrid) ? sitesGrid : null,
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
      redactForArtifacts(`${JSON.stringify(qaAudit, null, 2)}\n`),
      "utf8",
    );
  }
  const toolUsageEntries = await readToolUsageLedger();
  const spend = aggregateSpend({ chatResults: allChatResults, toolUsageEntries });
  await writeFile(join(ctx.outDir, "spend.json"), `${JSON.stringify(spend, null, 2)}\n`, "utf8");
  const ok = !ctx.qa || Boolean(qaAudit?.ok);
  return { ok, qaAudit, spend, hygiene };
}
