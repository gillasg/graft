import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execAsync } from "./cli-exec.mjs";
import { collectLiteralSecrets, redactText } from "./leak-guard.mjs";
import { buildQaArgs, QA_RESULT_MARKER } from "./qa-brief.mjs";

export const PRIVATE_QA_DIR = "mac-soak-private";

/**
 * Raw driver streams stay outside the artifact folder: a model answer can quote secrets from
 * live tool output, and the upload must stay clean even when that happens.
 */
export function privateQaDir(env = process.env) {
  return env.GRAFT_SOAK_PRIVATE_DIR || join(tmpdir(), PRIVATE_QA_DIR);
}

function num(value) {
  return Number(value ?? 0);
}

function applyEvent(event, acc) {
  const part = event.part;
  if (event.type === "text" && typeof part?.text === "string") acc.parts.push(part.text);
  if (event.type !== "step_finish" || !part?.tokens) return;
  const tokens = part.tokens;
  const cache = tokens.cache ?? {};
  acc.steps += 1;
  acc.usage.input += num(tokens.input);
  acc.usage.output += num(tokens.output);
  acc.usage.reasoning += num(tokens.reasoning);
  acc.usage.cacheRead += num(cache.read);
  acc.usage.cacheWrite += num(cache.write);
  acc.usage.cost += num(part.cost);
}

/** OpenCode's JSONL stream: text parts carry the answer, step-finish parts carry token usage. */
export function parseOpencodeJsonl(text) {
  const acc = {
    parts: [],
    usage: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    sessionID: "",
    steps: 0,
  };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.sessionID) acc.sessionID = event.sessionID;
    applyEvent(event, acc);
  }
  return {
    answer: acc.parts.join("\n").trim(),
    sessionID: acc.sessionID,
    steps: acc.steps,
    usage: acc.usage,
  };
}

/** The first complete JSON object after `from`, ignoring braces inside strings. */
export function jsonObjectAt(text, from) {
  const start = text.indexOf("{", from);
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/** The critique after the marker, else the largest trailing JSON object the model printed. */
export function extractCritique(answer) {
  const text = String(answer ?? "");
  const marker = text.lastIndexOf(QA_RESULT_MARKER);
  if (marker >= 0) {
    const after = jsonObjectAt(text, marker + QA_RESULT_MARKER.length);
    if (after) return after;
  }
  const lastBrace = text.lastIndexOf("{");
  for (let start = lastBrace; start >= 0; start = text.lastIndexOf("{", start - 1)) {
    const parsed = jsonObjectAt(text, start);
    if (parsed && (parsed.overallPass !== undefined || Array.isArray(parsed.findings)))
      return parsed;
    if (start === 0) break;
  }
  return undefined;
}

/**
 * Run `opencode run` with the brief. The raw stream is a shell log (tool output, env, tokens) and
 * stays in a private directory outside `outDir`, which the workflow wipes on every run; only the
 * answer, redacted, goes into the artifacts folder. A run killed at its time box still yields the
 * critique it had already printed.
 */
export async function runOpencodeQa(options) {
  const { model, prompt, files = [], timeoutMs = 1_800_000, bin = "opencode", outDir } = options;
  const args = buildQaArgs({ model, files, prompt });
  const privateDir = options.privateDir ?? privateQaDir();
  const streamPath = join(privateDir, "qa-opencode.jsonl");
  const res = await execAsync(bin, args, { timeoutMs });
  const parsed = parseOpencodeJsonl(res.stdout);
  const critique = extractCritique(parsed.answer);
  // The raw stream is a shell log: it stays in the private dir (diagnostics only), never in the
  // uploaded artifacts folder.
  await mkdir(privateDir, { recursive: true }).catch(() => undefined);
  await writeFile(streamPath, res.stdout, "utf8").catch(() => undefined);
  if (outDir) {
    await writeFile(join(privateDir, "qa-opencode-answer.md"), `${parsed.answer}\n`, "utf8").catch(
      () => undefined,
    );
    const safeAnswer = redactText(parsed.answer, collectLiteralSecrets());
    await writeFile(join(outDir, "qa-opencode-answer.md"), `${safeAnswer}\n`, "utf8").catch(
      () => undefined,
    );
  }
  return {
    // A critique the agent printed before its time ran out is still an answer.
    ok: Boolean(critique) || (res.code === 0 && Boolean(parsed.answer)),
    exitCode: res.code,
    timedOut: res.timedOut,
    streamPath,
    stderr: redactText(res.stderr.trim().slice(-600)),
    answer: parsed.answer,
    critique,
    sessionID: parsed.sessionID,
    steps: parsed.steps,
    usage: parsed.usage,
  };
}

/** Fail fast before a Mac minute is spent when the QA driver has no credentials. */
export function qaAuthMissing(env = process.env) {
  return !String(env.OPENCODE_AUTH_JSON ?? "").trim();
}
