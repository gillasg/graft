// The site-mapping bench's own pieces, offline: 30 tasks over 25 archetypes, every one hermetic,
// deterministic and free. Running it here keeps the fixture manifest and the slicer honest.
import assert from "node:assert/strict";
import test from "node:test";
import { loadManifest, renderMarkdown, runBenchmark } from "./site-mapping/run.mjs";

test("the manifest holds 30 tasks over 25 distinct app archetypes", async () => {
  const manifest = await loadManifest();
  assert.equal(manifest.tasks.length, 30);
  const archetypes = new Set(manifest.tasks.map((task) => task.archetype));
  assert.equal(archetypes.size, 25);
  assert.equal(manifest.tasks.filter((task) => task.kind === "write").length, 3);
});

test("every task passes, with real bytes saved and every write outcome right", async () => {
  const summary = await runBenchmark({ writeFiles: false });
  assert.equal(summary.tasks, 30);
  assert.equal(summary.archetypes, 25);
  assert.equal(summary.hitRate, 1, JSON.stringify(summary.results.filter((r) => !r.hit)));
  assert.equal(summary.schemaAccuracy, 1);
  assert.equal(summary.writeOutcomeAccuracy, 1);
  assert.equal(summary.writeHits, 3);
  assert.ok(summary.bytesSaved > 0);
  assert.equal(summary.perArchetype.length, 25);
});

test("two runs give the same answer", async () => {
  const first = await runBenchmark({ writeFiles: false });
  const second = await runBenchmark({ writeFiles: false });
  assert.deepEqual(first, second);
});

test("the report is readable and says when everything passed", async () => {
  const summary = await runBenchmark({ writeFiles: false });
  const markdown = renderMarkdown(summary);
  assert.match(markdown, /30 tasks over 25 app archetypes/);
  assert.match(markdown, /Hit rate \| 100\.0%/);
  assert.match(markdown, /Every task passed\./);
});
