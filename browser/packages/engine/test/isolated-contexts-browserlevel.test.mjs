// Browser-level routing for isolated contexts: Target.createBrowserContext,
// Target.disposeBrowserContext and Target.createTarget({browserContextId}) must never be sent
// on a chrome.debugger tab session (Chrome refuses them there with -32000). The extension
// delegates them to the bridge over the executor socket, and the bridge answers on its own
// browser-level WebSocket session. Here the bridge side is a fake socket: what is pinned is
// the delegation itself -- message shape, reply correlation, typed failures -- while the live
// browser-level session is proven by browser/test/isolated-contexts.e2e.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createBrowserContextNow,
  createTargetInContextNow,
  disposeBrowserContextNow,
  handleIsolatedBrowserReply,
  noteIsolatedBridgeSocket,
} from "../dist/native-browser-isolated-contexts.js";

function fakeSocket(readyState = 1) {
  return {
    readyState,
    sent: [],
    send(raw) {
      this.sent.push(JSON.parse(raw));
    },
  };
}

test("context calls delegate to the bridge with correlated replies", async () => {
  const socket = fakeSocket();
  noteIsolatedBridgeSocket(socket);

  const created = createBrowserContextNow();
  const createMessage = socket.sent.at(-1);
  assert.equal(createMessage.kind, "cdp.browserLevel");
  assert.equal(createMessage.method, "Target.createBrowserContext");
  assert.deepEqual(createMessage.params, {});
  assert.equal(
    handleIsolatedBrowserReply({
      kind: "cdp.result",
      id: createMessage.id,
      result: { browserContextId: "ctx-1" },
    }),
    true,
  );
  assert.equal(await created, "ctx-1");

  const targeted = createTargetInContextNow("ctx-1", "https://example.com/");
  const targetMessage = socket.sent.at(-1);
  assert.equal(targetMessage.method, "Target.createTarget");
  assert.deepEqual(targetMessage.params, {
    url: "https://example.com/",
    browserContextId: "ctx-1",
  });
  handleIsolatedBrowserReply({
    kind: "cdp.result",
    id: targetMessage.id,
    result: { targetId: "target-1" },
  });
  assert.equal(await targeted, "target-1");

  const disposed = disposeBrowserContextNow("ctx-1");
  const disposeMessage = socket.sent.at(-1);
  assert.equal(disposeMessage.method, "Target.disposeBrowserContext");
  assert.deepEqual(disposeMessage.params, { browserContextId: "ctx-1" });
  handleIsolatedBrowserReply({ kind: "cdp.result", id: disposeMessage.id, result: {} });
  assert.equal(await disposed, undefined);
});

test("a bridge error reply rejects the call, and unrelated replies are not consumed", async () => {
  const socket = fakeSocket();
  noteIsolatedBridgeSocket(socket);
  const pending = createBrowserContextNow();
  const message = socket.sent.at(-1);
  assert.equal(
    handleIsolatedBrowserReply({ kind: "cdp.result", id: "someone-else", result: {} }),
    false,
  );
  assert.equal(handleIsolatedBrowserReply({ kind: "cdp.command", id: message.id }), false);
  const rejection = assert.rejects(pending, /ISOCTX_BROWSER_SESSION_UNAVAILABLE/);
  assert.equal(
    handleIsolatedBrowserReply({
      kind: "cdp.result",
      id: message.id,
      error: "ISOCTX_BROWSER_SESSION_UNAVAILABLE: no browser endpoint configured",
    }),
    true,
  );
  await rejection;
});

test("without a connected bridge the failure is typed, never a tab-session attempt", async () => {
  noteIsolatedBridgeSocket(fakeSocket(3));
  await assert.rejects(
    createBrowserContextNow(),
    (error) => error.code === undefined && /ISOCTX_BROWSER_SESSION_UNAVAILABLE/.test(error.message),
  );
  await assert.rejects(
    createTargetInContextNow("ctx-1", "about:blank"),
    /ISOCTX_BROWSER_SESSION_UNAVAILABLE/,
  );
  await assert.rejects(disposeBrowserContextNow("ctx-1"), /ISOCTX_BROWSER_SESSION_UNAVAILABLE/);
});
