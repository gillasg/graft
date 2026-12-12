// Which tabs a cell touches: the pill's Stop and the end-of-cell cursor cleanup both key off
// this (run targets, tabs the cell opened, tabs its steps acted on).
import assert from "node:assert/strict";
import test from "node:test";
import { cellTabIds, cellUsesTab } from "../dist/code-runtime-cell.js";

const target = (tabId) => ({
  clientInstanceId: "c",
  browserRunId: "b",
  tabId,
  tabIncarnation: "i",
});
const cell = {
  run: { targets: [target(7)] },
  opened: new Map([["p1", target(9)]]),
  steps: [
    { action: { target: { tabId: 9 } } },
    { action: { target: { tabId: 11 } } },
    { action: {} },
    { action: { target: { tabId: "12" } } },
  ],
};

test("a cell uses its run targets and the tabs it opened", () => {
  assert.equal(cellUsesTab(cell, 7), true);
  assert.equal(cellUsesTab(cell, 9), true);
  assert.equal(cellUsesTab(cell, 11), false, "a step tab alone does not make the cell its owner");
  assert.equal(cellUsesTab(cell, 404), false);
});

test("cellTabIds is every tab the cell touched, once, numbers only", () => {
  assert.deepEqual(
    cellTabIds(cell).sort((a, b) => a - b),
    [7, 9, 11],
  );
});
