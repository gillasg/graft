import assert from "node:assert/strict";
import test from "node:test";
import { summarize, withLastStep } from "../dist/results.js";

// Batch 2, Hugging Face: a timed-out run's answer was the bare "Request aborted". It now says
// where the run stopped and what its last step ran into.
test("an aborted run names its last step and blocker", () => {
  const at = "2026-11-29T16:55:00.000Z";
  const entries = [
    {
      timestamp: at,
      message: {
        role: "assistant",
        content: [{ type: "tool-call", toolName: "browser_code", toolCallId: "c1", arguments: {} }],
      },
    },
    {
      timestamp: at,
      message: {
        role: "tool",
        toolCallId: "c1",
        isError: true,
        content: [
          {
            type: "text",
            text: "[did] Read → refused\nerror: SECRET_ON_PAGE: a password the vault filled is still in a field",
          },
        ],
      },
    },
    {
      timestamp: at,
      message: {
        role: "assistant",
        content: [],
        stopReason: "aborted",
        errorMessage: "Request aborted",
      },
    },
  ];
  const result = summarize(
    "x",
    "p",
    { chat: {}, runState: "idle", contextUsage: null, entries },
    1000,
    "finished",
  );
  assert.equal(result.status, "failed");
  assert.match(
    result.answer,
    /^Request aborted\. Stopped after 1 step, last browser_code: error: SECRET_ON_PAGE/,
  );
});

test("other errors and runs with no steps keep their message", () => {
  assert.equal(
    withLastStep("Rate limited", [{ tool: "t", summary: "{}\nerror: x" }]),
    "Rate limited",
  );
  assert.equal(withLastStep("Request aborted", []), "Request aborted");
  assert.equal(withLastStep(undefined, []), undefined);
});
