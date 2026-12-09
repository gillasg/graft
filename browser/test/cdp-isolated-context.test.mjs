// Target.createBrowserContext over the local CDP endpoint: contexts are created through the
// adapter, targets opened inside one carry its id, disposing closes its tabs first and then the
// context, and an endpoint without context support refuses plainly. The main (default) context
// can never be disposed.
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { CdpServer } from "../packages/cdp/dist/server.js";

function fakeAdapter(withContexts = true) {
  const calls = [];
  let tabSeq = 0;
  let ctxSeq = 0;
  const adapter = {
    calls,
    openTab: async (_session, url, browserContextId) => {
      calls.push(["openTab", url, browserContextId]);
      tabSeq += 1;
      return {
        tabId: tabSeq,
        targetId: `t${tabSeq}`,
        url,
        title: "x",
        ...(browserContextId ? { browserContextId } : {}),
      };
    },
    closeTab: async (_session, tabId) => {
      calls.push(["closeTab", tabId]);
    },
    listTabs: async () => [],
    command: async () => ({}),
  };
  if (withContexts) {
    adapter.createBrowserContext = async () => {
      calls.push(["createBrowserContext"]);
      ctxSeq += 1;
      return `ctx-${ctxSeq}`;
    };
    adapter.disposeBrowserContext = async (id) => {
      calls.push(["disposeBrowserContext", id]);
    };
  }
  return adapter;
}

function cdpClient(url) {
  const socket = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  const events = [];
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.id !== undefined && waiting.has(message.id)) {
      const done = waiting.get(message.id);
      waiting.delete(message.id);
      done(message);
      return;
    }
    events.push(message);
  });
  const opened = new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const send = async (method, params = {}) => {
    await opened;
    const callId = ++id;
    socket.send(JSON.stringify({ id: callId, method, params }));
    return new Promise((resolve) => waiting.set(callId, resolve));
  };
  return { send, events, close: () => socket.close() };
}

test("createBrowserContext lifecycle over CDP: create, target in context, dispose closes tabs first", async () => {
  const adapter = fakeAdapter();
  const server = new CdpServer("tok", adapter);
  const port = await server.start(0);
  const client = cdpClient(`ws://127.0.0.1:${port}/devtools/browser/x?token=tok`);
  try {
    const listed = await client.send("Target.getBrowserContexts");
    assert.deepEqual(listed.result.browserContextIds.length, 1);

    const created = await client.send("Target.createBrowserContext");
    assert.equal(created.result.browserContextId, "ctx-1");

    const listed2 = await client.send("Target.getBrowserContexts");
    assert.deepEqual(listed2.result.browserContextIds, ["browserkit", "ctx-1"]);

    const target = await client.send("Target.createTarget", {
      url: "https://app.example.com/",
      browserContextId: "ctx-1",
    });
    assert.equal(target.result.targetId, "t1");
    assert.deepEqual(adapter.calls.at(-1), ["openTab", "https://app.example.com/", "ctx-1"]);

    const targets = await client.send("Target.getTargets");
    const info = targets.result.targetInfos.find((t) => t.targetId === "t1");
    assert.equal(info.browserContextId, "ctx-1");

    const unknown = await client.send("Target.createTarget", {
      url: "about:blank",
      browserContextId: "ctx-404",
    });
    assert.match(unknown.error.message, /BrowserContext not found/);

    const disposed = await client.send("Target.disposeBrowserContext", {
      browserContextId: "ctx-1",
    });
    assert.deepEqual(disposed.result, {});
    assert.deepEqual(
      adapter.calls.slice(-2),
      [
        ["closeTab", 1],
        ["disposeBrowserContext", "ctx-1"],
      ],
      "the context's tab closes before the context is disposed",
    );

    const listed3 = await client.send("Target.getBrowserContexts");
    assert.deepEqual(listed3.result.browserContextIds, ["browserkit"]);

    const defaultDispose = await client.send("Target.disposeBrowserContext", {
      browserContextId: "browserkit",
    });
    assert.match(defaultDispose.error.message, /default browser context cannot be disposed/);
  } finally {
    client.close();
    await server.stop();
  }
});

test("an adapter without context support refuses creation plainly", async () => {
  const server = new CdpServer("tok", fakeAdapter(false));
  const port = await server.start(0);
  const client = cdpClient(`ws://127.0.0.1:${port}/devtools/browser/x?token=tok`);
  try {
    const reply = await client.send("Target.createBrowserContext");
    assert.match(reply.error.message, /not supported/);
    const listed = await client.send("Target.getBrowserContexts");
    assert.deepEqual(listed.result.browserContextIds, ["browserkit"]);
  } finally {
    client.close();
    await server.stop();
  }
});
