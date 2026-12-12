import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openChatStore } from "@graft/store";
import { ChatService } from "../dist/chat-service.js";
import { RoutineManagementTools } from "../dist/routine-management-tools.js";
import { FakePiPort } from "./fake-pi-port.mjs";

// watcher_history over a real store: a routine's checks are recorded the way the scheduler
// records them (recordCheck), then read back through the daemon tool with its ownership
// and argument checks.

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "graft-watcher-history-"));
  const store = openChatStore(join(root, "data"));
  const chats = new ChatService({ dataDirectory: join(root, "data"), store, pi: new FakePiPort() });
  t.after(async () => {
    chats.projects.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const chat = await chats.createDraft("History");
  const chatId = chat.chatId ?? chat.id;
  const tools = new RoutineManagementTools(
    store,
    { browserForChat: () => null },
    store.watcherHistory,
  );
  const routine = await tools.execute(
    "create_routine",
    {
      title: "Lamp price",
      instruction: "Tell me when it drops.",
      schedule: { kind: "interval", everyMinutes: 5 },
      check: "return { price: 100 }",
    },
    chatId,
  );
  const t0 = Date.parse("2026-12-01T09:00:00Z");
  for (let i = 0; i < 6; i += 1)
    store.watcherHistory.recordCheck(
      routine.routineId,
      { met: i === 5, value: { price: 120 - i * 5 } },
      { ts: t0 + i * 60_000, site: "example.com" },
    );
  return { store, tools, chatId, routineId: routine.routineId, t0 };
}

test("watcher_history reads back recorded checks as points, buckets and last-N", async (t) => {
  const { tools, chatId, routineId, t0 } = await fixture(t);

  const points = await tools.execute(
    "watcher_history",
    { routineId, field: "price", since: new Date(t0 + 60_000).toISOString() },
    chatId,
  );
  assert.equal(points.kind, "points");
  assert.deepEqual(
    points.points.map((point) => point.valueNum),
    [115, 110, 105, 100, 95],
  );
  assert.equal(points.points.at(-1).met, true);

  const buckets = await tools.execute(
    "watcher_history",
    { routineId, field: "price", bucketMs: 180_000 },
    chatId,
  );
  assert.equal(buckets.kind, "buckets");
  assert.deepEqual(
    buckets.buckets.map((bucket) => [bucket.count, bucket.min, bucket.max, bucket.mean]),
    [
      [3, 110, 120, 115],
      [3, 95, 105, 100],
    ],
  );

  const last = await tools.execute("watcher_history", { routineId, lastN: 2 }, chatId);
  assert.deepEqual(
    last.points.map((point) => point.valueNum),
    [100, 95],
  );
});

test("watcher_history is chat-scoped and validates its arguments", async (t) => {
  const { tools, chatId, routineId } = await fixture(t);
  const other = await tools.execute("watcher_history", { routineId }, chatId);
  assert.equal(other.kind, "points", "the owning chat reads its own routine");

  await assert.rejects(
    async () =>
      tools.execute("watcher_history", { routineId }, "9b0fe591-e591-4e59-9e59-9b0fe591e591"),
    /Routine does not exist in this Chat/,
  );
  await assert.rejects(
    async () => tools.execute("watcher_history", { routineId, since: "not-a-date" }, chatId),
    /since must be an ISO time/,
  );
  await assert.rejects(
    async () => tools.execute("watcher_history", { routineId, limit: 0 }, chatId),
    /limit must be an integer between 1 and 1000/,
  );
});
