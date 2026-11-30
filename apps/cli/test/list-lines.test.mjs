import assert from "node:assert/strict";
import test from "node:test";
import { chatLine, failingLine, routineLine, withLiveStatus } from "../dist/list-lines.js";

test("automation list shows the last run and its error", () => {
  const line = routineLine({
    routineId: "r1",
    title: "Top posts",
    enabled: true,
    chatId: "c1",
    lastRun: { state: "failed", at: "2026-11-30T17:55:00Z", error: "CHECK_FAILED: SITE_UNKNOWN" },
  });
  assert.match(line, /last failed 2026-11-30T17:55:00Z: CHECK_FAILED: SITE_UNKNOWN/);
  assert.match(
    routineLine({ routineId: "r1", runId: "x", queuedAt: "2026-11-30T18:00:00Z" }),
    /^Queued r1: run x/,
  );
});

test("attention names a failing automation and how to rerun it", () => {
  const line = failingLine({
    routineId: "r1",
    title: "MMT fare",
    lastRun: { state: "failed", at: "t", error: "CHECK_FAILED: TIMEOUT" },
  });
  assert.match(line, /automation "MMT fare" failed: CHECK_FAILED: TIMEOUT/);
  assert.match(line, /graft automation run r1$/);
});

test("graft chats reports a chat with a run in flight as running, a hand-off as waiting", () => {
  const base = { chatId: "c", title: "t", origin: "user", status: "ready" };
  assert.equal(withLiveStatus({ ...base, running: true }).status, "running");
  assert.equal(
    withLiveStatus({ ...base, running: true, waiting: { message: "Sign in" } }).status,
    "waiting",
  );
  assert.equal(withLiveStatus(base).status, "ready");
  assert.match(chatLine(withLiveStatus({ ...base, running: true })), /\[running\]$/);
});
