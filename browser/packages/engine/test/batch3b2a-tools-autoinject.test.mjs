import assert from "node:assert/strict";
import test from "node:test";
import { BurstWindow, BURST_LIMIT, BURST_WINDOW_MS } from "../dist/google-burst.js";
import { CONSOLE_RING, pushConsole } from "../dist/native-browser-console-ring.js";
import { autoInjectPacks, AUTO_INJECT_CAP } from "../dist/help-auto-inject.js";
import { browserConsoleApi } from "../dist/code-api-console.js";

function fakeClock() {
  let now = 0;
  return { now: () => now, sleep: async (ms) => void (now += ms) };
}

test("google burst window lets 6 start per 30 s, then waits", async () => {
  const clock = fakeClock();
  const burst = new BurstWindow(clock);
  const waits = [];
  for (let i = 0; i < BURST_LIMIT + 1; i++) waits.push((await burst.run(async () => i)).waitedMs);
  assert.deepEqual(waits.slice(0, BURST_LIMIT), Array(BURST_LIMIT).fill(0));
  assert.equal(waits[BURST_LIMIT], BURST_WINDOW_MS);
});

test("google burst window runs at most 2 at once", async () => {
  const burst = new BurstWindow(fakeClock());
  let running = 0,
    peak = 0;
  const task = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((done) => setImmediate(done));
    running--;
  };
  await Promise.all([burst.run(task), burst.run(task), burst.run(task), burst.run(task)]);
  assert.equal(peak, 2);
});

test("console ring keeps the last 1,000 entries with times", () => {
  const ring = [];
  for (let i = 0; i < CONSOLE_RING + 25; i++) pushConsole(ring, "log", "line " + i, i);
  assert.equal(ring.length, 1000);
  assert.equal(ring[0].text, "line 25");
  assert.equal(ring.at(-1).at, CONSOLE_RING + 24);
  pushConsole(ring, "error", "x".repeat(5000));
  assert.equal(ring.at(-1).text.length, 1000);
});

test("page.console filters by level, match, since and limit", () => {
  const filter = new Function(browserConsoleApi + "; return __consoleFilter;")();
  const entries = [
    { level: "log", text: "boot", at: 1 },
    { level: "warning", text: "slow api", at: 2 },
    { level: "error", text: "api failed", at: 3 },
  ];
  assert.deepEqual(
    filter(entries, { errors: true }).map((e) => e.at),
    [3],
  );
  assert.deepEqual(
    filter(entries, { level: "warning" }).map((e) => e.at),
    [2],
  );
  assert.deepEqual(
    filter(entries, { match: /api/ }).map((e) => e.at),
    [2, 3],
  );
  assert.deepEqual(
    filter(entries, { since: 1, limit: 1 }).map((e) => e.at),
    [3],
  );
});

test("help packs auto-inject by site and by keyword, capped", () => {
  const onX = autoInjectPacks("summarise this", ["https://x.com/someone/status/1"]);
  assert.deepEqual(
    onX.map((p) => [p.topic, p.reason]),
    [["x", "url"]],
  );
  assert.match(onX[0].text, /replies/);
  const words = autoInjectPacks("find the cheapest price and export a csv", []);
  assert.deepEqual(words.map((p) => p.topic).sort(), ["commerce", "export"]);
  const many = autoInjectPacks("cheapest price, csv export, captcha", [
    "https://gemini.google.com/",
  ]);
  assert.equal(many.length, AUTO_INJECT_CAP);
  assert.equal(many[0].topic, "ai-sites");
  assert.deepEqual(autoInjectPacks("what time is it", ["https://example.com/"]), []);
  assert.deepEqual(autoInjectPacks("look at nexample.com", []), []);
});
