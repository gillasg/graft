// The bridge's browser-level CDP WebSocket session: isolated-context calls
// (Target.createBrowserContext / disposeBrowserContext / createTarget with a browserContextId)
// run here, over a true browser session -- never relayed onto an extension tab session, where
// Chrome refuses them. The browser side is a fake WebSocket endpoint speaking just enough CDP;
// the live Chrome proof is isolated-contexts.e2e.test.mjs.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer, WebSocket } from "ws";
import { Bridge } from "../apps/bridge/dist/bridge-server.js";

const TOKEN = "t".repeat(43);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A fake Chrome browser endpoint: records commands (and their Origin), answers the three calls. */
async function fakeBrowser() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const received = [];
  const sockets = new Set();
  server.on("connection", (socket, request) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    received.push({ method: "__connect__", origin: request.headers.origin ?? null });
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw));
      received.push({ method: message.method, params: message.params ?? {}, origin: undefined });
      const result =
        message.method === "Target.createBrowserContext"
          ? { browserContextId: "ctx-fake-1" }
          : message.method === "Target.createTarget"
            ? { targetId: "target-fake-1" }
            : {};
      socket.send(JSON.stringify({ id: message.id, result }));
    });
  });
  await new Promise((done) => server.once("listening", done));
  return {
    received,
    url: `ws://127.0.0.1:${server.address().port}/devtools/browser/fake`,
    stop: () => {
      for (const socket of sockets) socket.terminate();
      server.close();
    },
  };
}

function fakeExecutor() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = WebSocket.OPEN;
  ws.send = (text) => ws.sent.push(JSON.parse(text));
  ws.close = () => {};
  return ws;
}

async function waitUntil(condition, label) {
  for (let waited = 0; waited < 2000; waited += 10) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`timed out waiting for ${label}`);
}

test("context calls run on the bridge browser session, directly and delegated from the extension", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bridge-browserlevel-"));
  const previousHome = process.env.BROWSERKIT_HOME;
  const previousWs = process.env.BROWSERKIT_BROWSER_WS_URL;
  process.env.BROWSERKIT_HOME = home;
  const fake = await fakeBrowser();
  process.env.BROWSERKIT_BROWSER_WS_URL = fake.url;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previousHome;
    if (previousWs === undefined) delete process.env.BROWSERKIT_BROWSER_WS_URL;
    else process.env.BROWSERKIT_BROWSER_WS_URL = previousWs;
    fake.stop();
    await rm(home, { recursive: true, force: true });
  });

  const bridge = new Bridge(TOKEN);
  t.after(() => bridge.browserLevel.close());
  // Direct (the local CDP endpoint's create/dispose path).
  assert.equal(await bridge.cdpBrowserContext("create"), "ctx-fake-1");
  const targeted = await bridge.browserLevel.command("Target.createTarget", {
    url: "about:blank",
    browserContextId: "ctx-fake-1",
  });
  assert.deepEqual(targeted, { targetId: "target-fake-1" });
  assert.equal(await bridge.cdpBrowserContext("dispose", "ctx-fake-1"), "");

  // Delegated (the extension executor asks over its socket; the bridge answers).
  const executor = fakeExecutor();
  bridge.attach(executor, "/graft/v1");
  executor.emit(
    "message",
    JSON.stringify({
      kind: "auth.hello",
      role: "extension-executor",
      connectionGrant: TOKEN,
      clientInstanceId: "exec-1",
    }),
  );
  executor.emit(
    "message",
    JSON.stringify({
      kind: "cdp.browserLevel",
      id: "sw-1",
      method: "Target.createBrowserContext",
      params: {},
    }),
  );
  await waitUntil(
    () => executor.sent.some((m) => m.kind === "cdp.result" && m.id === "sw-1"),
    "the delegated reply",
  );
  const reply = executor.sent.find((m) => m.kind === "cdp.result" && m.id === "sw-1");
  assert.deepEqual(reply.result, { browserContextId: "ctx-fake-1" });

  const methods = fake.received.filter((r) => r.method.startsWith("Target.")).map((r) => r.method);
  assert.deepEqual(methods, [
    "Target.createBrowserContext",
    "Target.createTarget",
    "Target.disposeBrowserContext",
    "Target.createBrowserContext",
  ]);
  const connect = fake.received.find((r) => r.method === "__connect__");
  assert.equal(connect.origin, null, "a Node CDP client sends no Origin, unlike in-browser JS");
});

test("without a configured browser endpoint the failure is typed, not a tab-session relay", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bridge-browserlevel-off-"));
  const previousHome = process.env.BROWSERKIT_HOME;
  const previousWs = process.env.BROWSERKIT_BROWSER_WS_URL;
  process.env.BROWSERKIT_HOME = home;
  delete process.env.BROWSERKIT_BROWSER_WS_URL;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previousHome;
    if (previousWs === undefined) delete process.env.BROWSERKIT_BROWSER_WS_URL;
    else process.env.BROWSERKIT_BROWSER_WS_URL = previousWs;
    await rm(home, { recursive: true, force: true });
  });
  const bridge = new Bridge(TOKEN);
  await assert.rejects(bridge.cdpBrowserContext("create"), /ISOCTX_BROWSER_SESSION_UNAVAILABLE/);
});
