import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openChatStore } from "@graft/store";
import { ChatService } from "../dist/chat-service.js";
import { RoutineManagementTools } from "../dist/routine-management-tools.js";
import { automationArgs, emailCheck, parseTrigger } from "../dist/routine-automation.js";
import { FakePiPort } from "./fake-pi-port.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "graft-routine-slot-"));
  const store = openChatStore(join(root, "data"));
  const chats = new ChatService({ dataDirectory: join(root, "data"), store, pi: new FakePiPort() });
  t.after(async () => {
    chats.projects.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const chat = await chats.createDraft("Slots");
  const tools = new RoutineManagementTools(store, { browserForChat: () => null });
  return { store, tools, chatId: chat.chatId ?? chat.id };
}

const every = { kind: "interval", everyMinutes: 15 };

test("a slot replaces the routine of the same title instead of adding a second one", async (t) => {
  const { store, tools, chatId } = await fixture(t);
  const first = await tools.execute(
    "create_routine",
    { title: "Lamp watch", instruction: "Tell me.", schedule: every, check: "true", slot: true },
    chatId,
  );
  const again = await tools.execute(
    "create_routine",
    { title: "lamp watch ", instruction: "Tell me now.", schedule: every, slot: true },
    chatId,
  );
  assert.equal(again.routineId, first.routineId);
  assert.equal(again.replaced, true);
  assert.equal(again.instruction, "Tell me now.");
  assert.equal(again.check, null, "a replace clears what the new call leaves out");
  assert.equal(store.listRoutines(chatId).filter((r) => !r.deletedAt).length, 1);
  // Without slot, create keeps its old meaning: a second routine.
  await tools.execute(
    "create_routine",
    { title: "Lamp watch", instruction: "x", schedule: every },
    chatId,
  );
  assert.equal(store.listRoutines(chatId).filter((r) => !r.deletedAt).length, 2);
});

test("automation_create is idempotent and maps an email trigger with push delivery", async (t) => {
  const { store, tools, chatId } = await fixture(t);
  const input = {
    title: "Invoice mail",
    instruction: "An invoice arrived: summarise it.",
    trigger: { kind: "email", from: "billing@", subject: "Invoice" },
    deliver: { push: "https://ntfy.sh/graft-test" },
  };
  const one = await tools.execute("automation_create", input, chatId);
  const two = await tools.execute("automation_create", input, chatId);
  assert.equal(two.routineId, one.routineId);
  assert.equal(store.listRoutines(chatId).filter((r) => !r.deletedAt).length, 1);
  assert.match(two.check, /bu\.inbox\.watch\("automation:invoice-mail"\)/);
  assert.equal(two.webhook.url, "https://ntfy.sh/graft-test");
  assert.equal(two.webhookOnly, true);
  assert.equal(two.effect, "read");
});

test("triggers: page listens, agent runs the instruction, bad kinds are refused", () => {
  const page = automationArgs({
    title: "t",
    instruction: "i",
    trigger: { kind: "page", url: "/api/x", type: "json" },
  });
  assert.deepEqual(page.listen, { url: "/api/x", type: "json" });
  const agent = automationArgs({ title: "t", instruction: "i" });
  assert.equal(agent.check, undefined);
  assert.deepEqual(agent.schedule, { kind: "interval", everyMinutes: 5 });
  assert.throws(() => parseTrigger({ kind: "sms" }), /trigger.kind/);
  assert.throws(
    () => automationArgs({ title: "t", instruction: "i", deliver: {} }),
    /deliver.push/,
  );
  assert.equal(
    automationArgs({
      title: "t",
      instruction: "i",
      deliver: { push: "https://p.test", agent: true },
    }).webhookOnly,
    false,
  );
  assert.match(emailCheck({ subject: 'say "hi"' }, "x"), /"say \\"hi\\""/);
});
