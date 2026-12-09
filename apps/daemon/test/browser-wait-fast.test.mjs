// With no Chrome connected, a browser cell fails within seconds; only a browser that dropped a
// moment ago (a reload, a restart) is waited for, and never past a minute from the drop.
import assert from "node:assert/strict";
import test from "node:test";
import {
  BrowserControlService,
  NO_BROWSER_WAIT_MS,
  RECONNECT_GRACE_MS,
  browserWaitMs,
} from "../dist/browser-control-service.js";

test("the wait is short with no browser, and bounded after a drop", () => {
  const now = 1_000_000;
  assert.equal(browserWaitMs(undefined, now), NO_BROWSER_WAIT_MS);
  assert.ok(NO_BROWSER_WAIT_MS <= 5_000);
  assert.equal(browserWaitMs(now - 10_000, now), RECONNECT_GRACE_MS - 10_000);
  assert.equal(browserWaitMs(now - RECONNECT_GRACE_MS - 1, now), NO_BROWSER_WAIT_MS);
});

test("a cell with no browser ever connected fails fast with a clear reason", async () => {
  const service = new BrowserControlService();
  const started = Date.now();
  const reply = JSON.parse(
    await service.execute("chat-1", "call-1", {
      codeCell: {
        code: "1",
        timeoutMs: 5_000,
        onCall: async () => undefined,
        onProgress: () => undefined,
      },
    }),
  );
  assert.equal(reply.error, "BROWSER_OFFLINE");
  assert.match(reply.detail, /Chrome is not connected/);
  assert.ok(Date.now() - started < 6_000, `took ${Date.now() - started} ms`);
});
