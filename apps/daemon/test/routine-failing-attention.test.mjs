// `graft attention list` shows every routine whose newest run failed, so a watcher that broke is
// visible instead of silent. The macOS soak's failing watcher never appeared; this pins the rule
// the CLI reads, and that a paused or deleted routine stays out of it.
import assert from "node:assert/strict";
import test from "node:test";
import { failingRoutines, lastRunOf } from "../dist/routine-run-status.js";

function store(routines, runs) {
  return {
    listRoutines: () => routines,
    getRoutine: (routineId) => routines.find((routine) => routine.routineId === routineId),
    listRoutineRuns: (routineId, limit = 10) =>
      (runs[routineId] ?? []).slice(0, limit).map((run) => ({ ...run })),
  };
}

const routine = (routineId, extra = {}) => ({
  routineId,
  title: `watch ${routineId}`,
  enabled: true,
  ...extra,
});

const run = (state, extra = {}) => ({
  runId: `run-${state}`,
  state,
  updatedAt: "2026-12-01T22:00:00.000Z",
  ...extra,
});

test("a watcher whose last run failed is listed as failing, with its error", () => {
  const routines = [routine("broken"), routine("healthy")];
  const runs = {
    broken: [
      run("failed", {
        lastError: "CHECK_FAILED: soak failure",
        completedAt: "2026-12-01T22:01:00.000Z",
      }),
    ],
    healthy: [run("completed")],
  };
  const failing = failingRoutines(store(routines, runs));
  assert.deepEqual(
    failing.map((item) => item.routineId),
    ["broken"],
  );
  assert.match(failing[0].lastRun.error, /soak failure/);
  assert.equal(failing[0].lastRun.state, "failed");
});

test("an uncertain or unavailable run counts as failing; a skipped one does not", () => {
  const routines = [routine("uncertain"), routine("unavailable"), routine("skipped")];
  const runs = {
    uncertain: [run("uncertain", { lastError: "ROUTINE_ACCEPTANCE_UNCERTAIN" })],
    unavailable: [run("unavailable", { lastError: "ROUTINE_TARGET_UNAVAILABLE" })],
    skipped: [run("skipped", { lastError: "SKIPPED: check returned false" })],
  };
  const failing = failingRoutines(store(routines, runs));
  assert.deepEqual(
    failing.map((item) => item.routineId).sort(),
    ["uncertain", "unavailable"].sort(),
  );
});

test("a paused, deleted or never-run routine is not listed", () => {
  const routines = [
    routine("paused", { enabled: false }),
    routine("deleted", { deletedAt: "2026-12-01T21:00:00.000Z" }),
    routine("new"),
  ];
  const runs = {
    paused: [run("failed", { lastError: "boom" })],
    deleted: [run("failed", { lastError: "boom" })],
  };
  assert.deepEqual(failingRoutines(store(routines, runs)), []);
  assert.equal(lastRunOf(store(routines, runs), "new"), undefined);
});

test("the newest run decides, even when an older one failed", () => {
  const routines = [routine("recovered")];
  const runs = {
    recovered: [run("completed"), run("failed", { lastError: "boom" })],
  };
  assert.deepEqual(failingRoutines(store(routines, runs)), []);
});
