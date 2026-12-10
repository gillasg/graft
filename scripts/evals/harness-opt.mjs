// Offline RRSI self-optimizing Ability loop (harness-opt).
//
// Regularized Recursive Self-Improvement (Google Research): a candidate change to a
// site's Ability is accepted only through non-compensatory selection gates — a high
// score never compensates for leakage, a within-noise gain, a pass regression, or a
// held-out failure. This module is the selection loop, not the optimizer: a live
// campaign drives it with real suite runs; tests and --dry-run drive it with
// in-memory fixture runners (no live site optimization in CI).
//
// Loop: candidate and main suites alternate (main first, so drift hits both) for up
// to `runs` runs each (default 6). A run is {score?, passRate?, cases?[{id,ok,heldOut?}], durationMs?}.
//   score     caller-owned quality metric, higher is better. Default: the run's
//             requirementPassRate, else passRate. A live speed campaign passes a
//             speed-aware score here; the gates do not change.
//   passRate  share of cases passed. Default: computed from cases, else score.
//   cases     per-case outcomes, used for the held-out gate.
//
// Gates (all must pass; every gate is reported, accepted = every gate passed):
//   1. anti-overfitting — the candidate diff (added lines only) contains no literal
//      copied from the case files: no case query/address/expected/selector/item
//      strings, and no hardcoded search URL. A hit rejects before any score counts.
//   2. noise — RRSI noise band delta = 2 * sample-stddev(main scores) from the
//      repeated main runs. The candidate's mean score must improve on main's mean
//      by strictly more than delta. Fewer than 2 runs a side cannot estimate a
//      band and fails this gate.
//   3. zero regression — candidate mean passRate >= main mean passRate. A
//      faster-but-flakier candidate is rejected here even if its score rose.
//   4. held-out — every held-out sibling case passes in every candidate run, and
//      at least one held-out case exists. Missing held-out coverage fails closed.
//
// On accept, at most 2 lessons (site/global scope) are written through the caller's
// writeLesson hook; more lessons offered are truncated and noted, never dropped
// silently. Rejected campaigns write no lessons.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const MAX_LESSONS = 2;
export const DEFAULT_RUNS = 6;

const FORBIDDEN_KEYS =
  /query|address|expected|expect|selector|item|title|name|value|text|url|path/i;

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

export function sampleStddev(values) {
  if (values.length < 2) return 0;
  const center = mean(values);
  const variance =
    values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/** RRSI noise band delta from repeated runs of the unchanged main suite: 2 * stddev. */
export function noiseBand(scores) {
  return 2 * sampleStddev(scores);
}

function runScore(run) {
  if (typeof run?.score === "number") return run.score;
  if (typeof run?.requirementPassRate === "number") return run.requirementPassRate;
  if (typeof run?.passRate === "number") return run.passRate;
  if (Array.isArray(run?.cases) && run.cases.length) {
    return run.cases.filter((entry) => entry.ok).length / run.cases.length;
  }
  return 0;
}

function runPassRate(run) {
  if (typeof run?.passRate === "number") return run.passRate;
  if (Array.isArray(run?.cases) && run.cases.length) {
    return run.cases.filter((entry) => entry.ok).length / run.cases.length;
  }
  return runScore(run);
}

/**
 * Salient literals copied from case files that a candidate diff may not contain.
 * Walks case objects for string values under keys like query/address/expected/
 * selector/item/title; explicit `forbiddenLiterals` always win when given.
 */
export function forbiddenLiteralsFromCases(cases = [], explicit) {
  if (Array.isArray(explicit) && explicit.length) {
    return explicit.filter((value) => typeof value === "string" && value.length >= 4);
  }
  const found = new Set();
  const walk = (value, key) => {
    if (typeof value === "string") {
      if (key && FORBIDDEN_KEYS.test(key) && value.trim().length >= 4) found.add(value.trim());
      return;
    }
    if (Array.isArray(value)) value.forEach((entry) => walk(entry, key));
    else if (value && typeof value === "object") {
      for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
    }
  };
  walk(cases, "");
  return [...found];
}

const HARDCODED_SEARCH_URL = /https?:\/\/[^\s"'`]*[?&](?:q|query|search|keyword)=([^&\s"'`]+)/i;

/**
 * Anti-overfitting diff inspection. Only added lines count (removals of a bad
 * literal are the fix, not the leak). Returns {ok, hits:[{literal, line, why}]}.
 */
export function inspectDiffForHardcoding(diffText, cases = [], options = {}) {
  const literals = forbiddenLiteralsFromCases(cases, options.forbiddenLiterals).map((value) =>
    value.toLowerCase(),
  );
  const hits = [];
  String(diffText ?? "")
    .split("\n")
    .forEach((line, index) => {
      if (!line.startsWith("+") || line.startsWith("+++")) return;
      const body = line.slice(1);
      const lower = body.toLowerCase();
      for (const literal of literals) {
        if (lower.includes(literal)) {
          hits.push({ literal, line: index + 1, why: "literal copied from a case file" });
        }
      }
      const url = body.match(HARDCODED_SEARCH_URL);
      if (url && decodeURIComponent(url[1]).length >= 4) {
        hits.push({ literal: url[0], line: index + 1, why: "hardcoded search query in URL" });
      }
    });
  return { ok: hits.length === 0, hits };
}

function heldOutGate(candidateRuns, cases) {
  const heldOut = (cases ?? []).filter((entry) => entry?.heldOut === true);
  // Runs also self-report held-out cases; trust the union, fail closed on neither.
  const fromRuns = new Map();
  for (const run of candidateRuns) {
    for (const entry of run?.cases ?? []) {
      if (entry?.heldOut === true) fromRuns.set(entry.id, true);
    }
  }
  // The suite definition is authoritative when supplied; run-reported flags are
  // only a fallback for callers that describe held-out cases solely in runs.
  const ids =
    heldOut.length || (cases ?? []).length
      ? heldOut.map((entry) => entry.id)
      : [...fromRuns.keys()];
  if (!ids.length) return { ok: false, detail: "no held-out sibling cases supplied" };
  const failures = [];
  for (const run of candidateRuns) {
    for (const id of ids) {
      const entry = (run?.cases ?? []).find((candidate) => candidate.id === id);
      if (!entry?.ok) failures.push(id);
    }
  }
  return {
    ok: failures.length === 0,
    detail: failures.length
      ? `held-out case(s) failed in candidate runs: ${[...new Set(failures)].join(", ")}`
      : `all ${ids.length} held-out case(s) passed in every candidate run`,
    heldOut: ids,
  };
}

/**
 * Run one alternating campaign and return the verdict. `runMain`/`runCandidate`
 * are async (runIndex) => run; `cases` describes the suite (held-out flags and
 * forbidden literals); `diff` is the candidate diff text; `lessons` <= 2 kept on
 * accept; `writeLesson(lesson)` persists one lesson (default: no-op writer is
 * replaced by the CLI's file writer, tests inject a capture).
 */
export async function runHarnessOpt({
  runMain,
  runCandidate,
  diff = "",
  cases = [],
  lessons = [],
  runs = DEFAULT_RUNS,
  writeLesson,
  forbiddenLiterals,
} = {}) {
  if (typeof runMain !== "function" || typeof runCandidate !== "function") {
    throw new Error("runHarnessOpt needs runMain and runCandidate functions");
  }
  const rounds = Math.max(0, Math.floor(runs));
  const mainRuns = [];
  const candidateRuns = [];
  const order = [];
  for (let index = 0; index < rounds; index += 1) {
    order.push("main");
    mainRuns.push(await runMain(index));
    order.push("candidate");
    candidateRuns.push(await runCandidate(index));
  }

  const mainScores = mainRuns.map(runScore);
  const candidateScores = candidateRuns.map(runScore);
  const delta = noiseBand(mainScores);
  const scoreGain = mean(candidateScores) - mean(mainScores);
  const mainPassRate = mean(mainRuns.map(runPassRate));
  const candidatePassRate = mean(candidateRuns.map(runPassRate));

  const leakage = inspectDiffForHardcoding(diff, cases, { forbiddenLiterals });
  const heldOut = heldOutGate(candidateRuns, cases);
  const gates = {
    antiOverfitting: {
      ok: leakage.ok,
      detail: leakage.ok
        ? "no case-file literals in added lines"
        : `${leakage.hits.length} hardcoded literal(s) in added lines`,
      hits: leakage.hits,
    },
    noise: {
      ok: mainRuns.length >= 2 && candidateRuns.length >= 2 && scoreGain > delta,
      detail:
        mainRuns.length < 2 || candidateRuns.length < 2
          ? "fewer than 2 runs a side: noise band cannot be estimated"
          : `gain ${scoreGain.toFixed(4)} vs noise band delta=${delta.toFixed(4)} (2*stddev of main scores)`,
      noiseBand: delta,
      scoreGain,
    },
    zeroRegression: {
      ok: candidatePassRate >= mainPassRate,
      detail: `pass rate main ${mainPassRate.toFixed(4)} -> candidate ${candidatePassRate.toFixed(4)}`,
      mainPassRate,
      candidatePassRate,
    },
    heldOut: { ok: heldOut.ok, detail: heldOut.detail, heldOut: heldOut.heldOut ?? [] },
  };
  const accepted = Object.values(gates).every((gate) => gate.ok);

  const keptLessons = accepted ? lessons.slice(0, MAX_LESSONS) : [];
  const lessonsWritten = [];
  if (accepted && typeof writeLesson === "function") {
    for (const lesson of keptLessons) {
      lessonsWritten.push(await writeLesson(lesson));
    }
  }

  return {
    accepted,
    order,
    runs: { main: mainRuns, candidate: candidateRuns },
    scores: { main: mainScores, candidate: candidateScores },
    delta: {
      mainMeanScore: mean(mainScores),
      candidateMeanScore: mean(candidateScores),
      noiseBand: delta,
      scoreGain,
    },
    gates,
    lessonsWritten,
    lessonsTruncated: accepted ? Math.max(0, lessons.length - keptLessons.length) : 0,
  };
}

/** Fixture world for --dry-run and tests: a shop search ability, main vs improved. */
export const FIXTURE_CASES = [
  { id: "search-mugs", query: "ceramic mug", heldOut: false },
  { id: "search-lamps", query: "desk lamp", heldOut: false },
  { id: "search-sibling", query: "stoneware teapot", heldOut: true },
];

export const FIXTURE_DIFF = [
  "--- a/abilities/shop-search.mjs",
  "+++ b/abilities/shop-search.mjs",
  "-  const url = '/search?q=' + encodeURIComponent(input.query);",
  "+  const url = '/search?' + new URLSearchParams({ q: input.query, sort: 'rank' });",
  "+  await page.waitForResponse((res) => res.url().includes('/search'));",
].join("\n");

export function fixtureRunner(variant) {
  const improving = variant === "candidate";
  return async (index) => {
    const jitter = [0, 0.01, -0.01, 0.005, -0.005, 0][index % 6];
    const base = improving ? 0.96 : 0.88;
    return {
      score: Number((base + jitter).toFixed(4)),
      passRate: improving ? 1 : 0.9,
      durationMs: improving ? 800 : 1200,
      cases: FIXTURE_CASES.map((entry) => ({
        id: entry.id,
        heldOut: entry.heldOut,
        ok: improving ? true : entry.id !== "search-lamps" || index % 3 !== 0,
      })),
    };
  };
}

export const FIXTURE_LESSONS = [
  {
    scope: "site",
    text: "Shop search: wait for the /search response before reading results; sort=rank matches the page default.",
  },
  {
    scope: "global",
    text: "Build search URLs from inputs with URLSearchParams, never by string concatenation.",
  },
];

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes("--dry-run")) {
    process.stdout.write(
      "harness-opt: offline selection loop. Use --dry-run for the fixture campaign (no live sites).\n",
    );
    process.exit(2);
  }
  const outIndex = args.indexOf("--out");
  const outDir = outIndex >= 0 ? args[outIndex + 1] : "harness-opt-out";
  const written = [];
  const verdict = await runHarnessOpt({
    runMain: fixtureRunner("main"),
    runCandidate: fixtureRunner("candidate"),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES,
    lessons: FIXTURE_LESSONS,
    writeLesson: async (lesson) => {
      await mkdir(join(outDir, "lessons"), { recursive: true });
      const path = join(outDir, "lessons", `${lesson.scope}.md`);
      await writeFile(path, `# ${lesson.scope} lesson\n\n${lesson.text}\n`, "utf8");
      written.push(path);
      return path;
    },
  });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n", "utf8");
  process.stdout.write(
    `${verdict.accepted ? "ACCEPT" : "REJECT"} gain=${verdict.delta.scoreGain} delta=${verdict.delta.noiseBand} lessons=${written.length}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
