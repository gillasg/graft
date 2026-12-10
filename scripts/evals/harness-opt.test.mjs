import assert from "node:assert/strict";
import test from "node:test";
import {
  FIXTURE_CASES,
  FIXTURE_DIFF,
  fixtureRunner,
  inspectDiffForHardcoding,
  noiseBand,
  runHarnessOpt,
} from "./harness-opt.mjs";

test("noiseBand is 2*stddev of repeated main scores and 0 for a constant suite", () => {
  assert.equal(noiseBand([0.9, 0.9, 0.9]), 0);
  assert.ok(noiseBand([0.88, 0.89, 0.87]) > 0);
  assert.equal(noiseBand([0.9]), 0);
});

test("anti-overfitting rejects case literals and hardcoded search URLs in added lines only", () => {
  const clean = inspectDiffForHardcoding(FIXTURE_DIFF, FIXTURE_CASES);
  assert.equal(clean.ok, true);

  const hardcoded = [
    "+  const url = '/search?q=ceramic mug';",
    "+  await page.click('.sku-8472');",
    "-  const url = '/search?q=ceramic mug';", // a removal is the fix, not a leak
  ].join("\n");
  const dirty = inspectDiffForHardcoding(hardcoded, FIXTURE_CASES);
  assert.equal(dirty.ok, false);
  assert.ok(dirty.hits.some((hit) => hit.literal === "ceramic mug"));

  const urlLeak = inspectDiffForHardcoding(
    "+  fetch('https://shop.test/search?query=desk%20lamp')",
    FIXTURE_CASES,
  );
  assert.equal(urlLeak.ok, false);
  assert.ok(urlLeak.hits.some((hit) => hit.why.includes("hardcoded search query")));
});

test("dry-run fixture campaign accepts: gain beats noise, no regression, held-out passes, <=2 lessons", async () => {
  const lessons = [];
  const verdict = await runHarnessOpt({
    runMain: fixtureRunner("main"),
    runCandidate: fixtureRunner("candidate"),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES,
    lessons: [
      { scope: "site", text: "wait for /search response" },
      { scope: "global", text: "URLSearchParams for inputs" },
      { scope: "global", text: "third lesson must be truncated" },
    ],
    writeLesson: async (lesson) => {
      lessons.push(lesson);
      return `lessons/${lesson.scope}.md`;
    },
  });
  assert.equal(verdict.accepted, true, JSON.stringify(verdict.gates, null, 2));
  assert.deepEqual(verdict.order.slice(0, 4), ["main", "candidate", "main", "candidate"]);
  assert.equal(verdict.runs.main.length, 6);
  assert.equal(verdict.runs.candidate.length, 6);
  assert.ok(verdict.delta.scoreGain > verdict.delta.noiseBand);
  assert.equal(lessons.length, 2);
  assert.equal(verdict.lessonsTruncated, 1);
});

test("within-noise gain is rejected even with no pass regression", async () => {
  const verdict = await runHarnessOpt({
    runMain: async (i) => ({
      score: [0.8, 0.9, 0.85][i % 3],
      passRate: 0.9,
      cases: FIXTURE_CASES.map((c) => ({ ...c, ok: true })),
    }),
    runCandidate: async () => ({
      score: 0.86,
      passRate: 0.9,
      cases: FIXTURE_CASES.map((c) => ({ ...c, ok: true })),
    }),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES,
    runs: 3,
  });
  assert.equal(verdict.accepted, false);
  assert.equal(verdict.gates.noise.ok, false);
  assert.equal(verdict.lessonsWritten.length, 0);
});

test("faster-but-flakier candidate is rejected on zero pass-rate regression", async () => {
  const verdict = await runHarnessOpt({
    runMain: async () => ({
      score: 0.9,
      passRate: 1,
      cases: FIXTURE_CASES.map((c) => ({ ...c, ok: true })),
    }),
    // Higher (speed-aware) score, lower pass rate: gates are non-compensatory.
    runCandidate: async () => ({
      score: 0.99,
      passRate: 0.5,
      cases: FIXTURE_CASES.map((c) => ({ ...c, ok: c.id !== "search-mugs" })),
    }),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES,
    runs: 3,
  });
  assert.equal(verdict.accepted, false);
  assert.equal(verdict.gates.zeroRegression.ok, false);
  assert.equal(verdict.gates.noise.ok, true);
});

test("hardcoded candidate is rejected before its score can matter", async () => {
  const diff = "+  const url = '/search?q=' + 'ceramic mug';";
  const verdict = await runHarnessOpt({
    runMain: fixtureRunner("main"),
    runCandidate: fixtureRunner("candidate"),
    diff,
    cases: FIXTURE_CASES,
    runs: 3,
    writeLesson: async () => {
      throw new Error("must not write lessons for a rejected candidate");
    },
  });
  assert.equal(verdict.accepted, false);
  assert.equal(verdict.gates.antiOverfitting.ok, false);
  assert.equal(verdict.lessonsWritten.length, 0);
});

test("held-out sibling failure (or no held-out cases at all) rejects", async () => {
  const failingHeldOut = await runHarnessOpt({
    runMain: fixtureRunner("main"),
    runCandidate: async (i) => ({
      ...(await fixtureRunner("candidate")(i)),
      cases: FIXTURE_CASES.map((c) => ({ ...c, ok: c.heldOut ? i !== 1 : true })),
    }),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES,
    runs: 3,
  });
  assert.equal(failingHeldOut.accepted, false);
  assert.equal(failingHeldOut.gates.heldOut.ok, false);

  const noHeldOut = await runHarnessOpt({
    runMain: fixtureRunner("main"),
    runCandidate: fixtureRunner("candidate"),
    diff: FIXTURE_DIFF,
    cases: FIXTURE_CASES.map((c) => ({ ...c, heldOut: false })),
    runs: 3,
  });
  assert.equal(noHeldOut.gates.heldOut.ok, false);
  assert.match(noHeldOut.gates.heldOut.detail, /no held-out/);
});

test("alternation is main-first, so suite drift hits both sides", async () => {
  const seen = [];
  await runHarnessOpt({
    runMain: async () => (
      seen.push("m"),
      { score: 0.8, passRate: 0.8, cases: [{ id: "h", heldOut: true, ok: true }] }
    ),
    runCandidate: async () => (
      seen.push("c"),
      { score: 0.95, passRate: 0.8, cases: [{ id: "h", heldOut: true, ok: true }] }
    ),
    diff: "",
    cases: [{ id: "h", heldOut: true }],
    runs: 2,
  });
  assert.deepEqual(seen, ["m", "c", "m", "c"]);
});
