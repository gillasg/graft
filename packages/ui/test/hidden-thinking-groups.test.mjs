import test from "node:test";
import assert from "node:assert/strict";
import { mergeHiddenThinking } from "../dist/transcript-assistant-entry.js";

const step = (id) => ({
  key: "step:" + id,
  toolCallId: id,
  toolName: "browser",
  state: "complete",
});
const group = (key, ...ids) => ({ kind: "tool-group", key, group: { key, steps: ids.map(step) } });
const thinking = (id) => ({
  kind: "entry",
  key: "entry:" + id,
  entry: {
    entryId: id,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", text: "Next I should read the cart" },
        { type: "tool-call", toolCallId: "c" + id, toolName: "browser", arguments: {} },
      ],
    },
  },
});
const answer = {
  kind: "entry",
  key: "entry:final",
  entry: {
    entryId: "final",
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] },
  },
};

test("with thinking hidden, tool batches split only by thinking merge into one group", () => {
  const rows = [
    group("g1", "a", "b"),
    thinking("t1"),
    group("g2", "c"),
    thinking("t2"),
    group("g3", "d"),
  ];
  const merged = mergeHiddenThinking(rows, true);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].key, "g1");
  assert.deepEqual(
    merged[0].group.steps.map((s) => s.toolCallId),
    ["a", "b", "c", "d"],
  );
  assert.equal(rows[0].group.steps.length, 2, "the model's own rows are never mutated");
});

test("with thinking shown, thinking still separates the groups", () => {
  const rows = [group("g1", "a"), thinking("t1"), group("g2", "b")];
  assert.deepEqual(mergeHiddenThinking(rows, false), rows);
});

test("visible text between batches keeps them apart, and trailing thinking is kept", () => {
  const rows = [group("g1", "a"), answer, group("g2", "b"), thinking("t9")];
  const merged = mergeHiddenThinking(rows, true);
  assert.deepEqual(
    merged.map((row) => row.key),
    ["g1", "entry:final", "g2", "entry:t9"],
  );
});
