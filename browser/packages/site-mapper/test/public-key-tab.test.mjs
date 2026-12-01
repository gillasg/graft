// A page call that needs the site's public client key (x-airbnb-api-key) never borrows the
// user's tab blind: with the key not yet seen, a fresh background tab is opened so the site's own
// startup calls carry it.
import assert from "node:assert/strict";
import test from "node:test";
import { keyedTabCode } from "../dist/runtime/transports.js";

async function run(code, seen) {
  let calls = 0;
  const __call = async () => ({ headers: calls++ >= 1 ? seen.later : seen.now });
  const AsyncFunction = (async () => {}).constructor;
  return new AsyncFunction(
    "__call",
    `${code}\nreturn { keyless: __keyless, wait: typeof __waitKeys === "function" ? (await __waitKeys(), true) : false };`,
  )(__call);
}

test("no key needed: the tab choice is unchanged", async () => {
  const out = await run(keyedTabCode("https://www.airbnb.com/", []), { now: {}, later: {} });
  assert.deepEqual(out, { keyless: false, wait: false });
});

test("a key already seen keeps the user's tab", async () => {
  const code = keyedTabCode("https://www.airbnb.com/", ["X-Airbnb-API-Key"]);
  const out = await run(code, { now: { "x-airbnb-api-key": "k" }, later: {} });
  assert.equal(out.keyless, false);
});

test("a key never seen opens a fresh tab and waits for its startup calls", async () => {
  const code = keyedTabCode("https://www.airbnb.com/", ["x-airbnb-api-key"]);
  const out = await run(code, { now: {}, later: { "x-airbnb-api-key": "k" } });
  assert.equal(out.keyless, true);
  assert.equal(out.wait, true);
});
