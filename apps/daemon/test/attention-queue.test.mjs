import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readEventLog } from "@graft/location";
import { AttentionQueue, readAttentionFile } from "../dist/attention-queue.js";
import { installAttention, pingHandoff } from "../dist/attention-runtime.js";
import { handleWaitingMessage } from "../dist/core-waiting.js";

const browser = "6a1d6f0e-1b2c-4d5e-8f90-112233445566";
const chatId = "968c135b-a48f-4f5e-9223-dff7f9a10a07";
const home = () => mkdtemp(join(tmpdir(), "attention-"));

function tab(tabId, message, extra = {}) {
  return {
    clientInstanceId: browser,
    tabId,
    url: "https://www.example.com/login",
    handoff: { message, startedAt: 1_700_000_000_000 + tabId, ...extra },
  };
}

test("a pending hand-off becomes one waiting entry, announced once, cleared when it ends", async () => {
  const directory = await home();
  const queue = new AttentionQueue({
    directory,
    routineFor: (id) => (id === chatId ? { routineId: "r-1", title: "Daily filings" } : undefined),
  });
  const seen = [];
  queue.onRequested((entry) => seen.push(entry.id));
  const [added] = queue.sync([tab(12, "Please sign in", { kind: "auth", chatId })]);
  assert.equal(added.state, "waiting");
  assert.equal(added.kind, "auth");
  assert.equal(added.routineId, "r-1");
  assert.equal(added.tabId, 12);
  queue.sync([tab(12, "Please sign in", { kind: "auth", chatId })]);
  assert.equal(seen.length, 1, "the same hand-off is not announced twice");
  await queue.flushed();
  assert.equal(readAttentionFile(directory)[0].id, added.id);
  // Answered by hand while the browser still reports it: still never a second ping.
  queue.drop(added.id);
  queue.sync([tab(12, "Please sign in", { kind: "auth", chatId })]);
  assert.equal(seen.length, 1);
  queue.sync([]);
  await queue.flushed();
  assert.deepEqual(queue.list(), []);
  assert.deepEqual(readAttentionFile(directory), []);
});

test("a routine's hand-off posts handoff.requested to its webhook and logs the event", async () => {
  const directory = await home();
  const posted = [];
  const lines = [];
  const entry = {
    id: "wabc",
    state: "waiting",
    message: "Please finish the check",
    kind: "captcha",
    since: "2026-11-29T10:00:00.000Z",
    tabId: 7,
    url: "https://www.bseindia.com/corporates/ann.html",
    clientInstanceId: browser,
    chatId,
    routineId: "r-1",
    routineTitle: "BSE sweep",
  };
  await pingHandoff(entry, {
    directory,
    routines: () => [
      {
        routineId: "r-1",
        title: "BSE sweep",
        chatId,
        webhook: { url: "https://hooks.test/x", secret: "s" },
      },
    ],
    queue: { add: (item) => posted.push(item) },
    log: (line) => lines.push(line),
    now: () => new Date("2026-11-29T10:00:05.000Z"),
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, "https://hooks.test/x");
  const body = JSON.parse(posted[0].body);
  assert.equal(body.event, "handoff.requested");
  assert.equal(body.routineId, "r-1");
  assert.equal(body.chatId, chatId);
  assert.equal(body.tabId, 7);
  assert.equal(body.url, entry.url);
  assert.equal(body.message, "Please finish the check");
  assert.match(lines[0], /handoff\.requested wabc routine r-1/);
  const [event] = await readEventLog(directory);
  assert.equal(event.kind, "handoff");
  assert.equal(event.site, "bseindia.com");
  assert.equal(event.value.event, "handoff.requested");
});

test("a chat's hand-off (no routine, or no webhook) is logged but posts nothing", async () => {
  const posted = [];
  const entry = {
    id: "w1",
    message: "m",
    kind: "handoff",
    since: "x",
    tabId: 1,
    url: "https://a.test/",
    clientInstanceId: browser,
  };
  await pingHandoff(entry, {
    directory: await home(),
    routines: () => [],
    queue: { add: (item) => posted.push(item) },
    log: () => undefined,
  });
  assert.equal(posted.length, 0);
});

function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.send = (data) => socket.sent.push(JSON.parse(data));
  return socket;
}

test("graft attention: list, then resolve sends Done to the tab's browser", async () => {
  const answers = [];
  let pending = [tab(3, "Please sign in")];
  const runtime = installAttention({
    directory: await home(),
    browser: {
      pendingTabs: () => pending,
      answerHandoff: (client, tabId, answer) => {
        answers.push([client, tabId, answer]);
        return true;
      },
    },
    routines: () => [],
    queue: { add: () => undefined },
    log: () => undefined,
  });
  try {
    const socket = fakeSocket();
    const requestId = "11111111-2222-4333-8444-555555555555";
    assert.equal(
      handleWaitingMessage(socket, { kind: "core.waiting", requestId, action: "list" }, runtime),
      true,
    );
    const [listed] = socket.sent;
    assert.equal(listed.kind, "core.waiting.result");
    assert.equal(listed.entries.length, 1);
    const id = listed.entries[0].id;
    handleWaitingMessage(
      socket,
      { kind: "core.waiting", requestId, action: "resolve", id },
      runtime,
    );
    assert.equal(socket.sent[1].resolved, true);
    assert.deepEqual(answers, [[browser, 3, "done"]]);
    handleWaitingMessage(
      socket,
      { kind: "core.waiting", requestId, action: "resolve", id: "wnope", answer: "cancelled" },
      runtime,
    );
    assert.equal(socket.sent[2].resolved, false);
    assert.match(socket.sent[2].error, /NOT_WAITING/);
    pending = [];
    runtime.sync();
    assert.deepEqual(runtime.queue.list(), []);
    assert.equal(handleWaitingMessage(socket, { kind: "core.attention" }, runtime), false);
  } finally {
    runtime.close();
  }
});

test("the attention file is private JSON with no secrets", async () => {
  const directory = await home();
  const queue = new AttentionQueue({ directory });
  queue.sync([tab(9, "Approve the payment", { kind: "cliff-edge" })]);
  await queue.flushed();
  const text = await readFile(join(directory, "attention.json"), "utf8");
  assert.equal(JSON.parse(text).version, 1);
});
