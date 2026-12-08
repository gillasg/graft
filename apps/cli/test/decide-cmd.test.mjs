import assert from "node:assert/strict";
import test from "node:test";
import { decideQuestion } from "../dist/decide-cmd.js";

test("decide builds yes/no, choice and score questions", () => {
  assert.equal(decideQuestion("is it open?").type, "bool");
  assert.deepEqual(decideQuestion("which?", "a, b").criteria, { a: "a", b: "b" });
  assert.equal(decideQuestion("how good?", undefined, true).criteria.length, 5);
  assert.throws(() => decideQuestion("which?", "a"), /at least two/);
});
