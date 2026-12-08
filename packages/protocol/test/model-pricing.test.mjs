import test from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_PRICES,
  USD_TO_INR,
  formatInr,
  formatSpend,
  formatUsd,
  priceFor,
  spendFor,
} from "../dist/model-pricing.js";

const usage = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

test("a listed model prices its input, output and cache tokens per million", () => {
  const hydrogen = priceFor("google", "gemini-4-hydrogen");
  assert.equal(hydrogen?.input, 1.25);
  const spend = spendFor("google", "gemini-4-hydrogen", usage);
  assert.equal(spend.priced, true);
  assert.equal(spend.usd, 1.25);
  assert.equal(spend.inr, 1.25 * USD_TO_INR);
});

test("the table covers the families the panel names", () => {
  for (const model of [
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "claude-opus-5",
    "claude-fable-5",
    "deepseek-v4.1-flash",
    "gpt-6-luna",
  ])
    assert.ok(priceFor(undefined, model), `${model} has a price`);
  assert.ok(MODEL_PRICES.length >= 10);
});

test("an unknown model reports no price instead of a guess", () => {
  const spend = spendFor("nobody", "mystery-1", usage);
  assert.deepEqual(spend, { usd: 0, inr: 0, priced: false });
  assert.equal(priceFor("nobody", "mystery-1"), undefined);
});

test("spend is written the way a bill reads", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(1.234), "$1.23");
  assert.equal(formatInr(0), "₹0");
  assert.equal(formatInr(1.62), "₹1.6");
  assert.equal(formatInr(1400), "₹1,400");
  assert.equal(formatSpend({ usd: 0.02, inr: 1.92, priced: true }), "₹1.9 · $0.02");
});
