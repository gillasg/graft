import assert from "node:assert/strict";
import { test } from "node:test";
import { writeOutcomeFields } from "../apps/bridge/dist/mcp-write-outcome.js";

test("a failed call after a write says it may have applied", () => {
  const fields = writeOutcomeFields({
    output: "x\nstateChangingRequests: POST https://a.test/order (1 unanswered)",
    error: "Timeout",
  });
  assert.equal(fields.structuredContent.writeOutcome.writeStatus, "may_have_applied");
  assert.equal(fields.structuredContent.writeOutcome.retryRule, "re_read_first");
});

test("a successful call carries no write outcome", () => {
  assert.deepEqual(writeOutcomeFields({ output: "ok" }), {});
});
