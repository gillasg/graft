import assert from "node:assert/strict";
import { test } from "node:test";
import { VERIFY_FIRST, writeFactsFromOutput, writeFailureOutcome } from "../dist/write-outcome.js";
import { writeNote } from "../dist/write-requests.js";

const cases = [
  { error: "CommitAlreadySent: x" },
  { error: "boom", enteredCommit: true },
  { error: "boom", incident: true },
  { error: "timeout", sentWrites: 1, unanswered: 1 },
  { error: "500", sentWrites: 1, statuses: [500] },
  { error: "dup", sentWrites: 1, statuses: [409] },
  { error: "odd", sentWrites: 1, statuses: [200] },
  { error: "none", sentWrites: 2 },
];

test("every may_have_applied failure tells the caller to re-read before retrying", () => {
  for (const facts of cases) {
    const outcome = writeFailureOutcome(facts);
    assert.equal(outcome.writeStatus, "may_have_applied", facts.error);
    assert.equal(outcome.retryRule, "re_read_first");
    assert.ok(outcome.message.includes(VERIFY_FIRST));
    assert.match(outcome.message, /re-read the site to verify .* before retrying/);
  }
});

test("other failures pick their retry rule", () => {
  assert.deepEqual(
    writeFailureOutcome({ error: "422", sentWrites: 1, statuses: [422] }).writeStatus,
    "not_applied",
  );
  assert.equal(writeFailureOutcome({ error: "BLOCKED: site" }).retryRule, "never");
  const pick = writeFailureOutcome({
    error: "Option Huge is not one of the choices",
    available: ["S", "M"],
  });
  assert.deepEqual(
    [pick.writeStatus, pick.retryRule, pick.available],
    ["not_attempted", "fix_input", ["S", "M"]],
  );
  assert.equal(writeFailureOutcome({ error: "Navigation timeout" }).retryRule, "repeat");
});

test("facts round-trip from a step's write note", () => {
  const note = writeNote(
    {
      requests: [
        {
          method: "POST",
          origin: "https://a.test",
          path: "/x",
          resourceType: "Fetch",
          count: 2,
          statuses: [422, 422],
          unanswered: 0,
          initiator: "page",
        },
        {
          method: "PUT",
          origin: "https://a.test",
          path: "/y",
          resourceType: "Fetch",
          count: 1,
          statuses: [],
          unanswered: 1,
          initiator: "page",
        },
      ],
    },
    [{ kind: "observation_gap" }],
  );
  const facts = writeFactsFromOutput(`out${note}`, "err");
  assert.deepEqual(
    [facts.sentWrites, facts.statuses, facts.unanswered, facts.incident],
    [2, [422, 422], 1, true],
  );
  assert.deepEqual(writeFactsFromOutput("plain", "e").sentWrites, 0);
});
