// Slice 2 of 3 of the 200-row paced export (see helpers/pace-fixture.mjs). A 67-row export at
// the pace must see zero 429s, the same assertion the single 200-row case made.
import assert from "node:assert/strict";
import test from "node:test";
import { pacedExportSlice } from "./helpers/pace-fixture.mjs";

test("the second 67-row slice of the export at the pace gets zero 429s", async () => {
  const limited = await pacedExportSlice("fixture-window.test", 67);
  assert.equal(limited, 0);
});
