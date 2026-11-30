import assert from "node:assert/strict";
import test from "node:test";
import { buildSiteModel } from "../dist/pipeline.js";
import { compileTester, isLinearPattern } from "../dist/bounded-regex.js";

function corpus(count) {
  const exchanges = [];
  for (let i = 0; i < count; i++) {
    exchanges.push({
      id: String(i),
      source: "flow",
      method: i % 3 ? "GET" : "POST",
      url: `https://www.example.com/api/v${i % 4}/items/${i}?q=${"x".repeat(i % 200)}&page=${i}`,
      status: 200,
      resourceType: "xhr",
      requestHeaders: {},
      responseHeaders: { "content-type": "application/json" },
      responseMime: "application/json",
      responseBody: JSON.stringify({ id: i, items: [{ name: `n${i}` }] }),
      startedAt: i,
      pageUrl: "https://www.example.com/",
    });
  }
  return exchanges;
}

const noise = Array.from({ length: 300 }, (_, i) => `^https://[^/]+/telemetry/${i}(/|$)`);

test("site model build on a large corpus with many noise patterns stays fast", async () => {
  const exchanges = corpus(5000);
  const heapBefore = process.memoryUsage().heapUsed;
  const started = performance.now();
  const { model } = await buildSiteModel(exchanges, {
    site: "example.com",
    learnedNoise: [...noise, "(a+)+b", "(x+x+)+y"],
    until: "filter",
  });
  const elapsed = performance.now() - started;
  assert.equal(model.stats.kept, 5000);
  assert.ok(elapsed < 3000, `filter took ${Math.round(elapsed)} ms`);
  const grown = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
  assert.ok(grown < 200, `heap grew ${Math.round(grown)} MB`);
});

test("a risky pattern draws on one shared budget instead of 100 ms per call", () => {
  assert.equal(isLinearPattern("^https://a\\.com/x"), true);
  assert.equal(isLinearPattern("(a+)+b"), false);
  const tester = compileTester("(a+)+b", { budget: { remainingMs: 150 } });
  const started = performance.now();
  let failures = 0;
  for (let i = 0; i < 50; i++) {
    try {
      tester("a".repeat(40) + "!");
    } catch {
      failures++;
    }
  }
  assert.ok(failures > 0);
  assert.ok(performance.now() - started < 1000);
});
