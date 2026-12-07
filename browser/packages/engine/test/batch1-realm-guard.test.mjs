// A browser_code cell cannot hang the daemon: its synchronous stretch is stopped by the vm's own
// timeout (which cell code cannot catch) and its realm is replaced, so the next cell starts clean.
// resetRepl() drops the chat's variables without restarting the runtime, and a bare top-level
// return is the cell's value.
import assert from "node:assert/strict";
import test from "node:test";
import { BrowserRealmServer } from "../dist/code-realm-server.js";
import {
  ensureAsyncCellSource,
  hotLoopMessage,
  isHotLoopTimeout,
  REALM_WORKER_HEAP_MB,
  realmResourceLimits,
  SYNC_HOT_LOOP_MS,
} from "../dist/code-realm-guard.js";

function harness() {
  const server = new BrowserRealmServer();
  const waits = new Map();
  const socket = {
    readyState: 1,
    send(text) {
      const frame = JSON.parse(text);
      setImmediate(() => {
        if (frame.kind === "browser.realm.op.reply") return waits.get(frame.opId)?.(frame);
        server.handle(
          { kind: "browser.realm.event.reply", eventId: frame.eventId, value: { ok: true } },
          socket,
        );
      });
    },
  };
  let sequence = 0;
  const op = (body) =>
    new Promise((resolve) => {
      const opId = String(++sequence);
      waits.set(opId, resolve);
      server.handle({ kind: "browser.realm.op", opId, op: body }, socket);
    });
  const cell = async (chatId, code, extra = {}) =>
    (await op({ kind: "cell", cellId: `c${++sequence}`, chatId, code, ...extra })).value;
  return { server, cell };
}

test("the worker heap is capped at 128 MB", () => {
  assert.equal(REALM_WORKER_HEAP_MB, 128);
  assert.deepEqual(realmResourceLimits(), { maxOldGenerationSizeMb: 128 });
});

test("the hot-loop guard is two seconds and its message tells the model what to change", () => {
  assert.equal(SYNC_HOT_LOOP_MS, 2000);
  assert.match(hotLoopMessage(), /timed out after 2 s of synchronous work/);
  assert.match(hotLoopMessage(300), /timed out after 0\.3 s/);
  assert.equal(isHotLoopTimeout(new Error("Script execution timed out after 2000ms")), true);
  assert.equal(isHotLoopTimeout(new Error("boom")), false);
});

test("cell source that could not be analysed still runs inside an async wrapper", () => {
  assert.equal(ensureAsyncCellSource("return 1 + 1"), "(async () => {return 1 + 1\n})()");
  const wrapped = "(async () => {return 1})()";
  assert.equal(ensureAsyncCellSource(wrapped), wrapped);
});

test("a bare top-level return is the cell's value", async () => {
  const { server, cell } = harness();
  assert.equal((await cell("a", "return 6 * 7")).value, 42);
  await server.close();
});

test("resetRepl() drops the chat's variables and keeps the runtime", async () => {
  const { server, cell } = harness();
  assert.equal((await cell("a", "const kept = 41; kept")).value, 41);
  assert.equal((await cell("a", "typeof resetRepl")).value, "function");
  await cell("a", "resetRepl()");
  const after = await cell("a", "typeof kept");
  assert.equal(after.value, "undefined");
  assert.equal((await cell("a", "'alive'")).value, "alive");
  await server.close();
});

test("a synchronous hot loop is stopped and the next cell starts clean", async () => {
  const { server, cell } = harness();
  const started = Date.now();
  const reply = await cell("b", "while (true) {}");
  assert.match(reply.error, /timed out after 2 s of synchronous work/);
  assert.equal(reply.reset, true);
  assert.ok(Date.now() - started < 6_000);
  assert.equal((await cell("b", "'alive'")).value, "alive");
  await server.close();
});
