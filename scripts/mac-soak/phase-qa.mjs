import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseTrailingJson, runGraft } from "./cli-exec.mjs";
import { aggregateSpend, formatSpendMarkdown, normalizeGeminiUsage } from "./spend.mjs";

function graftDataDir() {
  if (process.env.GRAFT_DATA_DIR) return process.env.GRAFT_DATA_DIR;
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Graft", "data");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "graft", "data");
}

async function readGeminiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const piDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const raw = await readFile(join(piDir, "auth.json"), "utf8").catch(() => "");
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    return String(parsed?.google?.key ?? "").trim();
  } catch {
    return "";
  }
}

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
  const files = await readdir(dir).catch(() => []);
  const shots = [];
  for (const name of files.filter((f) => f.endsWith(".png")).slice(0, 6)) {
    const buf = await readFile(join(dir, name)).catch(() => null);
    if (!buf || buf.length === 0) continue;
    shots.push({ name, base64: buf.toString("base64") });
  }
  return shots;
}

function buildQaPrompt(phaseResults, shots) {
  return [
    "You are auditing a live macOS 26 soak run of Graft (Chrome extension + daemon + CLI).",
    "Inspect the attached Retina macOS screenshots for font rendering, clipping, alignment, spacing, and dark-mode polish.",
    "Also review the structured phase results below and output ONLY valid JSON with keys:",
    '{"overallPass": boolean, "uiFindings": string[], "frictionDetected": boolean, "recommendedFollowUp": string | null, "summary": string}.',
    `Screenshots attached: ${shots.map((s) => s.name).join(", ") || "none"}.`,
    `Phase results: ${JSON.stringify(phaseResults).slice(0, 6000)}`,
  ].join("\n");
}

async function callGeminiVisionAudit(apiKey, model, phaseResults, shots) {
  const bareModel = model.includes("/") ? model.split("/").slice(1).join("/") : model;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(bareModel)}:generateContent`;
  const parts = [{ text: buildQaPrompt(phaseResults, shots) }];
  for (const shot of shots) {
    parts.push({ inlineData: { mimeType: "image/png", data: shot.base64 } });
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
    }),
    signal: globalThis.AbortSignal?.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Gemini QA audit HTTP ${res.status}`);
  const body = await res.json();
  const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "{}";
  const usage = normalizeGeminiUsage(body?.usageMetadata, model);
  return { critique: JSON.parse(text), usage };
}

async function runAdaptiveFollowUp(followUpPrompt, model, thinking) {
  if (!followUpPrompt || typeof followUpPrompt !== "string") return undefined;
  const res = await runGraft(
    [
      "run",
      followUpPrompt.slice(0, 400),
      "--model",
      model,
      "--thinking",
      thinking,
      "--timeout",
      "2",
      "--json",
    ],
    { timeoutMs: 130_000 },
  );
  const parsed = parseTrailingJson(res.stdout);
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  return first ? { ...first, model } : undefined;
}

export function renderSoakReport({ ctx, phases, spend, qaAudit }) {
  const lines = [
    "# Graft macOS Soak Report",
    "",
    `- Model: \`${ctx.model}\` (thinking: \`${ctx.thinking}\`)`,
    `- Fresh MCP site: ${ctx.site}`,
    `- QA Audit enabled: ${ctx.qa}`,
    "",
    "## Phase Summary",
    "",
    "| Phase | Status | Duration (s) |",
    "| --- | --- | ---: |",
  ];
  for (const p of phases) {
    lines.push(`| ${p.name} | ${p.ok ? "PASS" : "FAIL"} | ${(p.durationMs / 1000).toFixed(1)} |`);
  }
  lines.push("", "## Spend Summary", "", formatSpendMarkdown(spend), "");
  if (qaAudit) {
    lines.push(
      "## Visual QA Audit",
      "",
      `- Overall pass: ${qaAudit.critique?.overallPass ?? "n/a"}`,
      `- Summary: ${qaAudit.critique?.summary ?? "n/a"}`,
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function runQaAndSpendPhase(ctx, phaseResults, allChatResults) {
  const qaCalls = [];
  let qaAudit = null;
  const followUpChats = [];
  if (ctx.qa) {
    const apiKey = await readGeminiKey();
    const shots = await collectScreenshots(ctx.outDir);
    if (apiKey && shots.length > 0) {
      const result = await callGeminiVisionAudit(apiKey, ctx.model, phaseResults, shots);
      qaCalls.push(result.usage);
      qaAudit = {
        ok: Boolean(result.critique?.overallPass),
        critique: result.critique,
        screenshots: shots.map((s) => s.name),
      };
      if (result.critique?.frictionDetected && result.critique?.recommendedFollowUp) {
        const extra = await runAdaptiveFollowUp(
          result.critique.recommendedFollowUp,
          ctx.model,
          ctx.thinking,
        );
        if (extra) followUpChats.push(extra);
      }
    } else {
      qaAudit = { ok: false, skipped: true, reason: apiKey ? "no-screenshots" : "missing-api-key" };
    }
    await writeFile(
      join(ctx.outDir, "qa-audit.json"),
      `${JSON.stringify(qaAudit, null, 2)}\n`,
      "utf8",
    );
  }
  const toolUsageEntries = await readToolUsageLedger();
  const spend = aggregateSpend({
    chatResults: [...allChatResults, ...followUpChats],
    toolUsageEntries,
    qaCalls,
  });
  await writeFile(join(ctx.outDir, "spend.json"), `${JSON.stringify(spend, null, 2)}\n`, "utf8");
  return { ok: true, qaAudit, spend };
}
