// Slice 1 of 3 of the 200-row paced export (see helpers/pace-fixture.mjs). A 67-row export at
// the pace must see zero 429s; the other two slices run in their own files so CI shards finish
// together.
import assert from "node:assert/strict";
import test from "node:test";
import { pacedExportSlice } from "./helpers/pace-fixture.mjs";

test("a 67-row slice of the 200-row export at the pace gets zero 429s", async () => {
  const limited = await pacedExportSlice("fixture.test", 67);
  assert.equal(limited, 0);
});
