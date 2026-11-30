import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openChatStore } from "@graft/store";
import { ChatService } from "../dist/chat-service.js";
import { runExternalRoutine } from "../dist/external-routine-tool.js";
import { FakePiPort } from "./fake-pi-port.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "graft-external-routine-"));
  const store = openChatStore(join(root, "data"));
  const chats = new ChatService({ dataDirectory: join(root, "data"), store, pi: new FakePiPort() });
  t.after(async () => {
    chats.projects.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const options = (session, args) => ({
    store,
    createChat: async (title, origin) => chats.createDraft(title, undefined, origin),
    getChat: (chatId) => store.getChat(chatId),
    session,
    args,
  });
  return { store, chats, options };
}

test("an outside agent creates, lists, pauses and deletes only its own routines", async (t) => {
  const { chats, options, store } = await fixture(t);
  const created = await runExternalRoutine(
    options("mcp", {
      action: "create",
      title: "Watch lamps",
      instruction: "Check the lamp listings and tell me about new ones.",
      schedule: "every 15 minutes",
      check: "return true",
      sites: ["shop.example"],
    }),
  );
  assert.ok(created.routineId);
  assert.equal(created.title, "Watch lamps");
  assert.equal(created.enabled, true);
  assert.deepEqual(created.sites, ["shop.example"]);
  assert.equal(created.check, true);
  assert.equal(
    store.getChat(created.chatId)?.origin,
    "mcp",
    "a new chat carries the caller's origin",
  );

  const mcpList = await runExternalRoutine(options("mcp", { action: "list" }));
  assert.deepEqual(
    mcpList.map((routine) => routine.routineId),
    [created.routineId],
  );
  assert.deepEqual(await runExternalRoutine(options("cli", { action: "list" })), []);

  await assert.rejects(
    () => runExternalRoutine(options("cli", { action: "pause", routineId: created.routineId })),
    /not created by cli/,
  );
  const paused = await runExternalRoutine(
    options("mcp", { action: "pause", routineId: created.routineId }),
  );
  assert.equal(paused.enabled, false);

  await assert.rejects(
    () => runExternalRoutine(options("cli", { action: "delete", routineId: created.routineId })),
    /not created by cli/,
  );
  assert.deepEqual(
    await runExternalRoutine(options("mcp", { action: "delete", routineId: created.routineId })),
    { routineId: created.routineId, deleted: true },
  );
  assert.equal(store.getRoutine(created.routineId)?.deletedAt !== null, true);

  const pinned = await runExternalRoutine({
    ...options("cli", {
      action: "create",
      title: "Submit the form",
      instruction: "Submit it.",
      schedule: "every 15 minutes",
      check: "return { ok: true }",
      webhook: "https://example.com/hooks/graft",
      webhookSecret: "top-secret",
      webhookOnly: true,
      browser: "Work",
    }),
    resolveBrowser: async (name, chatId) => {
      assert.equal(name, "Work");
      assert.ok(chatId);
      return "22222222-2222-4222-8222-222222222222";
    },
  });
  assert.equal(pinned.webhook, "https://example.com/hooks/graft");
  assert.equal(pinned.webhookOnly, true);
  assert.equal(pinned.effect, "irreversible");
  assert.equal(pinned.requiredBrowserInstanceId, "22222222-2222-4222-8222-222222222222");
  assert.equal(JSON.stringify(pinned).includes("top-secret"), false);
  const stored = store.getRoutine(pinned.routineId);
  assert.equal(stored.webhook.secret, "top-secret");
  assert.equal(stored.webhookOnly, true);

  // A routine in a chat the user made is the user's: an outside agent cannot manage it.
  const userChat = await chats.createDraft("User chat", undefined, "user");
  const now = new Date();
  const userRoutine = store.createRoutine({
    routineId: randomUUID(),
    chatId: userChat.chatId,
    title: "User routine",
    instruction: "Check something.",
    check: null,
    sites: [],
    schedule: { kind: "interval", everyMinutes: 15, anchorUtc: now.toISOString(), timeZone: "UTC" },
    nextDueAt: new Date(now.getTime() + 900_000).toISOString(),
    requiredBrowserInstanceId: null,
    enabled: true,
    deletedAt: null,
    revision: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  await assert.rejects(
    () => runExternalRoutine(options("mcp", { action: "pause", routineId: userRoutine.routineId })),
    /not created by mcp/,
  );
});

test("a read-only watch defaults to read, shows its last run, runs on demand and surfaces failures", async (t) => {
  const { options, store } = await fixture(t);
  const watch = await runExternalRoutine(
    options("cli", {
      action: "create",
      title: "Top posts",
      instruction: "Tell me about new top posts.",
      schedule: "every 15 minutes",
      check: "return await site.run('subreddit-top-week', {})",
      sites: ["reddit.com"],
    }),
  );
  assert.equal(watch.effect, "read", "a watcher is a read unless marked write");
  const plain = await runExternalRoutine(
    options("cli", { action: "create", instruction: "Post my daily update.", schedule: "daily" }),
  );
  assert.equal(plain.effect, "write");
  const marked = await runExternalRoutine(
    options("cli", {
      action: "create",
      instruction: "Watch it.",
      schedule: "daily",
      check: "return true",
      effect: "write",
    }),
  );
  assert.equal(marked.effect, "write");

  const queued = await runExternalRoutine(
    options("cli", { action: "run", routineId: watch.routineId }),
  );
  assert.equal(queued.routineId, watch.routineId);
  assert.equal(store.getRoutineRun(queued.runId).state, "due", "the scheduler picks it up");

  store.updateRoutineRun(
    queued.runId,
    {
      state: "failed",
      lastError: "CHECK_FAILED: SITE_UNKNOWN",
      completedAt: new Date().toISOString(),
    },
    new Date().toISOString(),
  );
  const listed = await runExternalRoutine(options("cli", { action: "list" }));
  const row = listed.find((routine) => routine.routineId === watch.routineId);
  assert.equal(row.lastRun.state, "failed");
  assert.match(row.lastRun.error, /SITE_UNKNOWN/);
  const failing = await runExternalRoutine(options("mcp", { action: "failing" }));
  assert.deepEqual(
    failing.map((routine) => routine.routineId),
    [watch.routineId],
  );
  await assert.rejects(
    runExternalRoutine(options("cli", { action: "run", routineId: "nope" })),
    /No routine nope/,
  );
});
