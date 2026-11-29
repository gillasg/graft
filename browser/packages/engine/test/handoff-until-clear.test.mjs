// Batch 2, Stack Overflow: with the debugger blocked by another extension, the check probe failed,
// was read as "no check left", and bu.handoff({wait: true}) cancelled itself at once and reported
// solved, so the next bu.state() threw DEBUGGER_DETACHED. A probe that cannot run is not a clear.
import assert from "node:assert/strict";
import test from "node:test";
import { browserMediaChallengesApi } from "../dist/code-api-media-challenges.js";

const start = browserMediaChallengesApi.indexOf("async function __handoffUntilClear(");
const end = browserMediaChallengesApi.indexOf("\n}\n", start) + 2;
const source = browserMediaChallengesApi.slice(start, end);

function run(peek, userDoneMs) {
  const calls = { cancel: 0, handoffs: [] };
  const bu = {
    handoff: async (message, options) => {
      calls.handoffs.push(options);
      return {
        wait: () => new Promise((done) => setTimeout(done, userDoneMs)),
        cancel: async () => void calls.cancel++,
      };
    },
  };
  const browser = { page: () => ({ peek }) };
  const fn = new Function(
    "bu",
    "browser",
    "__pageChallenge",
    "__states",
    "__key",
    `${source}\nreturn __handoffUntilClear;`,
  )(
    bu,
    browser,
    () => [],
    new Map(),
    () => "k",
  );
  return fn("Please pass the check", { tabId: 7 }, {}).then((result) => ({ result, calls }));
}

test("a blocked debugger keeps the hand-off waiting for the user's Done", async () => {
  const blocked = async () => {
    throw new Error("DEBUGGER_DETACHED: Tab 7 is blocked by another extension");
  };
  const { result, calls } = await run(blocked, 2500);
  assert.equal(result.by, "done");
  assert.equal(result.solved, true);
  assert.equal(calls.cancel, 0);
  assert.equal(calls.handoffs.length, 1);
});

test("a check that really clears still ends the hand-off by itself", async () => {
  let reads = 0;
  const peek = async () => (reads++ === 0 ? [{ kind: "bot-check" }] : []);
  const { result, calls } = await run(peek, 60_000);
  assert.equal(result.by, "cleared");
  assert.equal(calls.cancel, 1);
});
