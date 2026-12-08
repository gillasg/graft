import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chooseDecisionModel, decisionUsage, recordDecisionUsage } from "../dist/decision-model.js";

const m = (provider, id) => ({ provider, id });

test("the saved decision model wins, else the preferred order, else the first", () => {
  const free = m("opencode", "jev-1.13-free");
  const go = m("opencode-go", "gemini-decision-1");
  const other = m("baseten", "bison-1");
  assert.equal(
    chooseDecisionModel([free, go, other], { provider: "baseten", model: "bison-1" }),
    other,
  );
  assert.equal(chooseDecisionModel([free, go, other], undefined), go);
  assert.equal(chooseDecisionModel([free, other], { provider: "gone", model: "x" }), free);
  assert.equal(chooseDecisionModel([other], undefined), other);
  assert.equal(chooseDecisionModel([], undefined), undefined);
});

test("decision usage goes to the ledger and into the chat it ran for", async () => {
  const directory = await mkdtemp(join(tmpdir(), "decision-"));
  const handlers = {};
  const appended = [];
  decisionUsage().factory({
    on: (name, fn) => void (handlers[name] = fn),
    appendUsage: (record) => appended.push(record),
  });
  handlers.session_start({}, { sessionManager: { getSessionId: () => "s1" } });
  const usage = { input: 100, output: 2, cacheRead: 0, cacheWrite: 0, cost: { total: 0.0001 } };
  await recordDecisionUsage(
    { sessionDirectory: directory, sessionId: "s1" },
    m("opencode-go", "gemini-decision-1"),
    { usage },
  );
  const line = JSON.parse((await readFile(join(directory, "tool-usage.jsonl"), "utf8")).trim());
  assert.equal(line.source, "decision");
  assert.equal(line.cost, 0.0001);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].kind, "decision");
  handlers.session_shutdown();
  await recordDecisionUsage(
    { sessionDirectory: directory, sessionId: "s1" },
    m("opencode-go", "gemini-decision-1"),
    { usage },
  );
  assert.equal(appended.length, 1);
});
