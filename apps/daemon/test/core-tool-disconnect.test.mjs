// An external tool call (an MCP client, `graft tool`) runs only while its client is connected:
// when the socket closes mid-call the work is aborted, so a gone client cannot leave the daemon
// driving Chrome. A finished call leaves nothing to abort, and an explicit cancel still stops one.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { handleToolRequest } from "../dist/core-transport.js";

function socket() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = WebSocket.OPEN;
  ws.send = (text) => ws.sent.push(JSON.parse(text));
  return ws;
}

function service(work) {
  return {
    externalTools: () => ["browser_code"],
    callExternalTool: (tool, session, input, signal) => work({ tool, session, input, signal }),
  };
}

const call = (overrides = {}) => ({
  kind: "core.tool.call",
  requestId: randomUUID(),
  tool: "browser_code",
  session: "s",
  arguments: { code: "await new Promise(() => {})" },
  ...overrides,
});

const tick = () => new Promise((done) => setTimeout(done, 0));

test("closing the client mid-tool aborts the work and sends nothing", async () => {
  const ws = socket();
  let signal;
  const browser = service(
    (run) =>
      new Promise((resolve) => {
        signal = run.signal;
        signal.addEventListener("abort", () => resolve({ content: [] }));
      }),
  );
  assert.equal(
    handleToolRequest(ws, call(), browser, async () => {}),
    true,
  );
  await tick();
  assert.equal(signal.aborted, false);
  ws.readyState = WebSocket.CLOSED;
  ws.emit("close");
  assert.equal(signal.aborted, true, "the in-flight tool is aborted at once");
  await tick();
  assert.equal(ws.sent.length, 0, "nothing is sent to a closed client");
});

test("a finished tool leaves nothing to abort when the client later closes", async () => {
  const ws = socket();
  let signal;
  const browser = service(async (run) => {
    signal = run.signal;
    return { content: [{ type: "text", text: "ok" }] };
  });
  handleToolRequest(ws, call(), browser, async () => {});
  await tick();
  assert.equal(ws.sent[0].kind, "core.tool.result");
  ws.emit("close");
  assert.equal(signal.aborted, false);
});

test("core.tool.cancel still stops a running tool", async () => {
  const ws = socket();
  let signal;
  const browser = service(
    (run) =>
      new Promise((resolve) => {
        signal = run.signal;
        signal.addEventListener("abort", () => resolve({ content: [] }));
      }),
  );
  const request = call();
  handleToolRequest(ws, request, browser, async () => {});
  await tick();
  assert.equal(
    handleToolRequest(
      ws,
      { kind: "core.tool.cancel", requestId: request.requestId },
      browser,
      async () => {},
    ),
    true,
  );
  assert.equal(signal.aborted, true);
});
