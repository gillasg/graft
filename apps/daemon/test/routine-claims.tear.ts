// Watcher-scheduler claim concurrency model.
//
// Drives the real SqliteRoutineStore claim path (claimDueRoutineSlots / createManualRoutineRun /
// updateRoutineRun) together with the scheduler's collectDueSlots: concurrent ticks claiming the
// same slots, a stale tick racing a fresh one, manual runs racing scheduled ones, and run-state
// patches racing completion. The invariant under test is the scheduler's core promise: a watcher
// fires at most once per slot, overlapping work coalesces instead of stacking, and a run's state
// never regresses. Full tick dispatch (agent invocation behind the claims) is covered by
// routine-watcher.test.mjs; the claim transaction is where a double-fire would be born.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import Database from "better-sqlite3";
import { asChatId } from "@graft/domain";
import { migrate, SqliteProductStore } from "@graft/store";
import { collectDueSlots } from "../src/routine-schedule.js";

const ROUTINE_ID = "11111111-2222-4333-8444-555555555555";
const CHAT_ID = "968c135b-a48f-4f5e-9223-dff7f9a10a07";
const T0 = "2030-01-01T00:00:00.000Z";
const NOW_A = "2030-01-01T00:12:00.000Z";
const NOW_B = "2030-01-01T01:12:00.000Z";
type Now = typeof NOW_A | typeof NOW_B;

interface App {
  db: Database.Database;
  store: SqliteProductStore;
  counter: number;
  firstRead: { revision: number; nextDueAt: string } | null;
}

type Act =
  | { op: "claim"; now: Now }
  | { op: "claimStale"; now: Now }
  | { op: "manual" }
  | { op: "advance"; to: "pending" | "accepted" | "running" | "completed" | "failed" | "due" };

interface RunSeen {
  runId: string;
  state: string;
  slot: string;
}

interface Reply {
  runs: RunSeen[];
  nextDueAt?: string;
}

interface Snap {
  nextDueAt: string | null;
  runs: Array<[string, string, string]>;
}

interface State {
  runStates: Record<string, string>;
  slots: string[];
  lastNextDueAt: string;
}

const RANK: Record<string, number> = {
  due: 0,
  pending: 1,
  accepted: 2,
  running: 3,
  completed: 4,
  failed: 4,
  unavailable: 4,
  uncertain: 4,
  skipped: 4,
  coalesced: 4,
};

function seen(run: { runId: string; state: string; scheduledSlot: string }): RunSeen {
  return { runId: run.runId, state: run.state, slot: run.scheduledSlot };
}

const claims = host<App, Act, Reply, Snap>({
  open: (): App => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    migrate(db);
    // Routines belong to a chat (foreign key); seed the draft chat the routine lives in.
    db.prepare(
      `INSERT INTO chats (chat_id, title, working_directory, status, created_at, updated_at)
       VALUES (?, ?, ?, 'draft', ?, ?)`,
    ).run(CHAT_ID, "Claim test", "/tmp", T0, T0);
    const store = new SqliteProductStore(db);
    store.createRoutine({
      routineId: ROUTINE_ID,
      chatId: asChatId(CHAT_ID),
      title: "Price watch",
      instruction: "Tell me if the price dropped.",
      check: "true",
      checkShell: null,
      sites: [],
      listen: null,
      schedule: { kind: "interval", everyMinutes: 5, anchorUtc: T0, timeZone: "UTC" },
      nextDueAt: T0,
      requiredBrowserInstanceId: null,
      webhook: null,
      webhookOnly: false,
      effect: "write",
      enabled: true,
      deletedAt: null,
      revision: 1,
      createdAt: T0,
      updatedAt: T0,
    });
    return { db, store, counter: 0, firstRead: null };
  },
  close: (app) => {
    app.db.close();
  },
  act: (app, a) => {
    if (a.op === "manual") {
      app.counter += 1;
      const run = app.store.createManualRoutineRun({
        runId: `run-${app.counter}`,
        routineId: ROUTINE_ID,
        scheduledSlot: `manual:${app.counter}`,
        now: NOW_A,
      });
      return { runs: [seen(run)] };
    }
    if (a.op === "advance") {
      const runs = app.store.listRoutineRuns(ROUTINE_ID, 50);
      const first = runs[0];
      if (!first) return { runs: [] };
      const updated = app.store.updateRoutineRun(first.runId, { state: a.to }, NOW_A);
      return { runs: [seen(updated)] };
    }
    const routine = app.store.getRoutine(ROUTINE_ID);
    if (!routine?.nextDueAt) return { runs: [] };
    if (!app.firstRead)
      app.firstRead = { revision: routine.revision, nextDueAt: routine.nextDueAt };
    const expected =
      a.op === "claimStale"
        ? app.firstRead
        : { revision: routine.revision, nextDueAt: routine.nextDueAt };
    const collected = collectDueSlots(routine.schedule, expected.nextDueAt, a.now, ROUTINE_ID);
    const slots = collected.slots.map((slot) => {
      app.counter += 1;
      return { runId: `run-${app.counter}`, scheduledSlot: slot };
    });
    const claimed = app.store.claimDueRoutineSlots({
      routineId: ROUTINE_ID,
      expectedRevision: expected.revision,
      expectedNextDueAt: expected.nextDueAt,
      nextDueAt: collected.nextDueAt,
      now: a.now,
      slots,
    });
    return {
      runs: claimed.map(seen),
      nextDueAt: app.store.getRoutine(ROUTINE_ID)?.nextDueAt ?? undefined,
    };
  },
  observe: (app) => ({
    nextDueAt: app.store.getRoutine(ROUTINE_ID)?.nextDueAt ?? null,
    runs: app.store
      .listRoutineRuns(ROUTINE_ID, 50)
      .map((run) => [run.runId, run.state, run.scheduledSlot] as [string, string, string]),
  }),
});

export default test<Act, State, { claims: typeof claims }>({
  id: "routine-claims",
  maxSteps: 14,
  concurrency: 2,
  hosts: { claims },
  state: (): State => ({ runStates: {}, slots: [], lastNextDueAt: T0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "claim", now: NOW_A }, 3),
      choice<Act>({ op: "claim", now: NOW_B }, 2),
      choice<Act>({ op: "claimStale", now: NOW_A }, 2),
      choice<Act>({ op: "claimStale", now: NOW_B }, 1),
      choice<Act>({ op: "manual" }, 2),
      choice<Act>({ op: "advance", to: "pending" }, 1),
      choice<Act>({ op: "advance", to: "accepted" }, 1),
      choice<Act>({ op: "advance", to: "running" }, 1),
      choice<Act>({ op: "advance", to: "completed" }, 2),
      choice<Act>({ op: "advance", to: "failed" }, 1),
      choice<Act>({ op: "advance", to: "due" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.claims.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    for (const run of r.runs) {
      const previous = w.state.runStates[run.runId];
      if (previous !== undefined) {
        const mayAdvance =
          previous === run.state ||
          (previous === "uncertain" && (run.state === "completed" || run.state === "failed")) ||
          (RANK[run.state] >= RANK[previous] && RANK[previous] < 4);
        assert(
          mayAdvance,
          "run-state-never-regresses",
          `run ${run.runId} went ${previous} -> ${run.state}`,
        );
      }
      // A state patch re-reports the run's own slot; only a newly created run claims one.
      if (previous === undefined) {
        assert(
          !w.state.slots.includes(run.slot),
          "slot-claimed-once",
          `slot ${run.slot} was claimed twice`,
        );
      }
      w.state.runStates[run.runId] = run.state;
      w.state.slots.push(run.slot);
    }
    if (r.nextDueAt !== undefined) {
      assert(
        r.nextDueAt >= w.state.lastNextDueAt,
        "next-due-at-monotonic",
        `${w.state.lastNextDueAt} -> ${r.nextDueAt}`,
      );
      w.state.lastNextDueAt = r.nextDueAt;
    }
    void sent;
  },
  check(w) {
    const snap = w.snapshots.claims;
    const dueCount = snap.runs.filter(([, state]) => state === "due").length;
    expect(dueCount <= 1, "at-most-one-due-run").toEqual(true);
    const slots = snap.runs.map(([, , slot]) => slot);
    expect(new Set(slots).size === slots.length, "snapshot-slots-unique").toEqual(true);
    const observedStates = snap.runs.map(([runId, state]) => `${runId}=${state}`).sort();
    const replyStates = Object.entries(w.state.runStates)
      .map(([runId, state]) => `${runId}=${state}`)
      .sort();
    expect(observedStates, "snapshot-states-match-replies").toEqual(replyStates);
    expect(snap.nextDueAt, "snapshot-next-due-at").toEqual(w.state.lastNextDueAt);
  },
});
