// The site-mapping benchmark, offline and hermetic: 30 tasks over 25 app archetypes, each backed
// by a local fixture. A read task runs the same path/limit/byte selection the mapper records and
// compares the records; a write task runs the write-outcome verifier on the response it would see.
// No browser, no network, no model, and the same answer every time.
//
// Usage:
//   node benchmarks/site-mapping/run.mjs [--print json|md] [--no-write]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

async function loadTools() {
  // Built by `pnpm build` before the tests run; the benchmark never reimplements the slicer.
  const slicer = await import("../../browser/packages/site-mapper/dist/select-json.js");
  const verifier = await import("../../browser/packages/site-mapper/dist/write-outcome.js");
  return { selectJson: slicer.selectJson, verifyWrite: verifier.verifyWrite };
}

export async function loadManifest(dir = HERE) {
  const text = await readFile(join(dir, "manifest.json"), "utf8");
  const manifest = JSON.parse(text);
  if (!Array.isArray(manifest.tasks) || manifest.tasks.length === 0)
    throw new Error("the manifest has no tasks");
  const ids = new Set();
  for (const task of manifest.tasks) {
    if (ids.has(task.id)) throw new Error(`duplicate task ${task.id}`);
    ids.add(task.id);
    if (!task.archetype) throw new Error(`${task.id} has no archetype`);
    if (!task.fixture) throw new Error(`${task.id} has no fixture`);
  }
  return manifest;
}

function schemaScore(task, rows) {
  if (!task.schema?.length) return { present: 0, total: 0 };
  let present = 0;
  let total = 0;
  for (const row of rows) {
    for (const field of task.schema) {
      total += 1;
      if (row && typeof row === "object" && Object.hasOwn(row, field)) present += 1;
    }
  }
  return { present, total };
}

function readTask(task, text, tools) {
  const before = Buffer.byteLength(text);
  const result = tools.selectJson(text, task.select, {
    ...(task.maxBytes !== undefined ? { maxBytes: task.maxBytes } : {}),
  });
  const actual = result.values[task.output] ?? [];
  const hit = JSON.stringify(actual) === JSON.stringify(task.expect);
  const truncationOk = task.truncated === undefined || result.truncated === task.truncated;
  return {
    actual,
    hit: hit && truncationOk,
    bytesBefore: before,
    bytesAfter: result.bytes,
    schema: schemaScore(task, actual),
    detail: hit
      ? truncationOk
        ? undefined
        : `truncation ${result.truncated}, expected ${task.truncated}`
      : `got ${JSON.stringify(actual).slice(0, 240)}`,
  };
}

function writeTask(task, text, tools) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  const verdict = tools.verifyWrite({
    ...(task.status !== undefined ? { status: task.status } : {}),
    body,
  });
  return {
    actual: verdict.status,
    hit: verdict.status === task.expect,
    bytesBefore: 0,
    bytesAfter: 0,
    schema: { present: 0, total: 0 },
    detail:
      verdict.status === task.expect
        ? undefined
        : `got ${verdict.status} (${verdict.reason}), expected ${task.expect}`,
  };
}

function emptyTotals(archetype) {
  return {
    archetype,
    tasks: 0,
    hits: 0,
    schemaPresent: 0,
    schemaTotal: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    writeTasks: 0,
    writeHits: 0,
  };
}

function addResult(totals, task, result) {
  totals.tasks += 1;
  totals.hits += result.hit ? 1 : 0;
  totals.schemaPresent += result.schema.present;
  totals.schemaTotal += result.schema.total;
  totals.bytesBefore += result.bytesBefore;
  totals.bytesAfter += result.bytesAfter;
  if (task.kind === "write") {
    totals.writeTasks += 1;
    totals.writeHits += result.hit ? 1 : 0;
  }
}

function rate(part, whole) {
  return whole === 0 ? 1 : Number((part / whole).toFixed(4));
}

export async function runBenchmark(options = {}) {
  const dir = options.dir ?? HERE;
  const tools = options.tools ?? (await loadTools());
  const manifest = await loadManifest(dir);
  const perArchetype = new Map();
  const results = [];
  const overall = emptyTotals("all");
  for (const task of manifest.tasks) {
    const text = await readFile(join(dir, "fixtures", task.fixture), "utf8");
    const result =
      task.kind === "write" ? writeTask(task, text, tools) : readTask(task, text, tools);
    results.push({
      id: task.id,
      archetype: task.archetype,
      kind: task.kind ?? "read",
      hit: result.hit,
      bytesBefore: result.bytesBefore,
      bytesAfter: result.bytesAfter,
      ...(result.detail ? { detail: result.detail } : {}),
    });
    addResult(overall, task, result);
    const bucket = perArchetype.get(task.archetype) ?? emptyTotals(task.archetype);
    addResult(bucket, task, result);
    perArchetype.set(task.archetype, bucket);
  }
  const archetypes = [...perArchetype.values()]
    .map((bucket) => ({
      archetype: bucket.archetype,
      tasks: bucket.tasks,
      hits: bucket.hits,
      hitRate: rate(bucket.hits, bucket.tasks),
      schemaAccuracy: rate(bucket.schemaPresent, bucket.schemaTotal),
      bytesBefore: bucket.bytesBefore,
      bytesAfter: bucket.bytesAfter,
      bytesSaved: Math.max(0, bucket.bytesBefore - bucket.bytesAfter),
    }))
    .sort((a, b) => a.archetype.localeCompare(b.archetype));
  const summary = {
    version: manifest.version,
    tasks: overall.tasks,
    archetypes: archetypes.length,
    hits: overall.hits,
    hitRate: rate(overall.hits, overall.tasks),
    schemaAccuracy: rate(overall.schemaPresent, overall.schemaTotal),
    bytesBefore: overall.bytesBefore,
    bytesAfter: overall.bytesAfter,
    bytesSaved: Math.max(0, overall.bytesBefore - overall.bytesAfter),
    writeTasks: overall.writeTasks,
    writeHits: overall.writeHits,
    writeOutcomeAccuracy: rate(overall.writeHits, overall.writeTasks),
    perArchetype: archetypes,
    results,
  };
  if (options.writeFiles !== false) await writeReports(summary, dir);
  return summary;
}

export function renderMarkdown(summary) {
  const lines = [
    "# Site-mapping benchmark",
    "",
    `${summary.tasks} tasks over ${summary.archetypes} app archetypes, all offline.`,
    "",
    "| Measure | Result |",
    "| --- | --- |",
    `| Hit rate | ${(summary.hitRate * 100).toFixed(1)}% (${summary.hits}/${summary.tasks}) |`,
    `| Schema accuracy | ${(summary.schemaAccuracy * 100).toFixed(1)}% |`,
    `| Write-outcome accuracy | ${(summary.writeOutcomeAccuracy * 100).toFixed(1)}% (${summary.writeHits}/${summary.writeTasks}) |`,
    `| Bytes saved by selectJson | ${summary.bytesSaved} of ${summary.bytesBefore} |`,
    "",
    "| Archetype | Tasks | Hits | Schema | Bytes saved |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const row of summary.perArchetype)
    lines.push(
      `| ${row.archetype} | ${row.tasks} | ${row.hits}/${row.tasks} | ${(row.schemaAccuracy * 100).toFixed(0)}% | ${row.bytesSaved} |`,
    );
  const failed = summary.results.filter((result) => !result.hit);
  lines.push("", failed.length === 0 ? "Every task passed." : "Failures:", "");
  for (const result of failed) lines.push(`- ${result.id} (${result.archetype}): ${result.detail}`);
  return `${lines.join("\n").trim()}\n`;
}

async function writeReports(summary, dir) {
  const out = join(dir, "results");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "latest.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(out, "summary.md"), renderMarkdown(summary));
}

function argument(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const summary = await runBenchmark({ writeFiles: !process.argv.includes("--no-write") });
  if (argument("--print", "md") === "json") console.log(JSON.stringify(summary, null, 2));
  else process.stdout.write(renderMarkdown(summary));
  if (summary.hitRate < 1) process.exitCode = 1;
}
