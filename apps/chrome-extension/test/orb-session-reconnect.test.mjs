// Batch 3 (dash.cloudflare.com, github.com): a prompt sent from the cursor box after the daemon
// restarted went to the closed catalog line, or waited forever on the tab capture, and the box
// sat on "Thinking" with no chat. The line now connects again, and a capture that never answers
// sends the prompt without that page.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const src = fileURLToPath(new URL("../src/", import.meta.url));

async function load(t) {
  const directory = await mkdtemp(fileURLToPath(new URL("./.orb-session-", import.meta.url)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stub = join(directory, "connection.ts");
  await writeFile(
    stub,
    [
      "export const connectPage = async (grant) => globalThis.__connect(grant);",
      "export const connectionErrorMessage = (code) => String(code);",
      "export const subscribeSavedChat = async () => ({ kind: 'chat.resumed' });",
      "export const homeSites = async () => [];",
    ].join("\n"),
  );
  const outfile = join(directory, "bundle.mjs");
  await build({
    entryPoints: [src + "orb/orb-session.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "stub-connection",
        setup(b) {
          b.onResolve(
            { filter: /(ui-connection|chat-subscribe-client|site-facts)(\.js)?$/ },
            () => ({
              path: stub,
            }),
          );
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

const CATALOG = {
  kind: "chat.model-catalog",
  catalog: {
    defaultModel: { provider: "p", id: "m" },
    models: [{ provider: "p", id: "m", defaultThinkingLevel: "low" }],
  },
};

function fakeClient(name, log) {
  const socket = new globalThis.EventTarget();
  socket.readyState = 1;
  const client = {
    name,
    socket,
    sent: [],
    send(request) {
      if (socket.readyState !== 1) throw new Error("The local Chat connection is closed.");
      client.sent.push(request);
      log.push([name, request.operation]);
      return 0;
    },
    async waitFor() {
      const last = client.sent.at(-1);
      const result =
        last.operation === "chat.create"
          ? { kind: "chat.created", chat: { chatId: "c-" + name } }
          : CATALOG;
      return { kind: "command.completed", requestId: last.requestId, result };
    },
    subscribe() {},
    close() {
      socket.readyState = 3;
    },
    drop() {
      socket.readyState = 3;
      socket.dispatchEvent(new globalThis.Event("close"));
    },
  };
  return client;
}

test("a prompt after a daemon restart connects again and creates its chat", async (t) => {
  const { OrbSession } = await load(t);
  globalThis.WebSocket = { OPEN: 1 };
  // The tab capture never answers: the prompt still goes, without the page.
  globalThis.chrome = { runtime: { sendMessage: () => new Promise(() => {}) } };
  const log = [];
  const clients = [];
  globalThis.__connect = () => {
    const client = fakeClient("line" + clients.length, log);
    clients.push(client);
    return { kind: "connected", client };
  };
  const listener = { event() {}, snapshot() {}, closed() {} };
  const session = new OrbSession(5, listener);
  await session.connect();
  clients[0].drop();
  const started = Date.now();
  let created;
  await session.start("hello", [5], (chatId) => (created = chatId));
  assert.equal(created, "c-line1", "the chat was created on the new line");
  assert.ok(Date.now() - started < 8_000, "the capture did not hold the prompt");
  const create = clients[1].sent.find((request) => request.operation === "chat.create");
  assert.equal(create.payload.initialSubmit.text, "hello");
  assert.equal(create.payload.initialSubmit.browserContexts, undefined);
});

// Batch 4 (codepen.io): the pill sat on "Thinking" for minutes with no chat. The daemon answered
// pings but never the model list, and that request waited ten minutes. It is now bounded, and a
// prompt picks the model again instead of waiting on a stuck early pick.
test("a model list that never answers fails the send instead of holding it", async (t) => {
  const { OrbSession, MODEL_WAIT_MS } = await load(t);
  assert.ok(MODEL_WAIT_MS <= 20_000, "the model list is bounded");
  globalThis.WebSocket = { OPEN: 1 };
  globalThis.chrome = { runtime: { sendMessage: async () => null } };
  const log = [];
  globalThis.__connect = () => {
    const client = fakeClient("stuck", log);
    client.waitFor = (_predicate, _after, timeoutMs) =>
      timeoutMs === undefined
        ? new Promise(() => {})
        : Promise.reject(new Error("The local Chat request timed out."));
    return { kind: "connected", client };
  };
  const session = new OrbSession(5, { event() {}, snapshot() {}, closed() {} });
  await session.connect();
  await assert.rejects(session.start("hello", [5]), /timed out/);
  const asks = log.filter(([, operation]) => operation === "chat.model-catalog").length;
  assert.equal(asks, 2, "the stuck early pick was retried once, then the error surfaced");
});
