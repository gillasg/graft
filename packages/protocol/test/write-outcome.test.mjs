import assert from "node:assert/strict";
import { test } from "node:test";
import { writeOutcomeLine, writeOutcomeOf } from "../dist/index.js";

test("reads a valid write outcome and ignores anything else", () => {
  const outcome = {
    writeStatus: "not_attempted",
    retryRule: "fix_input",
    message: "Size XXL is not offered.",
    available: ["S", "M"],
  };
  assert.deepEqual(writeOutcomeOf({ writeOutcome: outcome }), outcome);
  assert.equal(writeOutcomeOf({ writeOutcome: { writeStatus: "maybe" } }), undefined);
  assert.equal(writeOutcomeOf(undefined), undefined);
  assert.equal(
    writeOutcomeLine(outcome),
    "[writeStatus=not_attempted retryRule=fix_input] Size XXL is not offered. Available: S, M.",
  );
});
