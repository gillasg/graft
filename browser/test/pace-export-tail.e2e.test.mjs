// Slice 3 of 3 of the 200-row paced export (see helpers/pace-fixture.mjs). The last 66 rows at
// the pace must see zero 429s, so every one of the 200 rows is covered across the three files.
import assert from "node:assert/strict";
import test from "node:test";
import { pacedExportSlice } from "./helpers/pace-fixture.mjs";

test("the final 66-row slice of the export at the pace gets zero 429s", async () => {
  const limited = await pacedExportSlice("fixture-tail.test", 66);
  assert.equal(limited, 0);
});
