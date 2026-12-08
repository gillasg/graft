// `graft cookies export --raw` and `graft session detach` through the daemon: the daemon reads the
// raw cookies, writes them to a 0600 file itself, and the client gets only the count and path.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { handleBrowserRun } from "../dist/core-browser.js";

const SECRET = "sid-value-must-not-leak";

function socket() {
  const sent = [];
  return {
    sent,
    readyState: WebSocket.OPEN,
    send: (text) => sent.push(text),
    once: () => undefined,
  };
}

function browser(answer) {
  const calls = [];
  return {
    calls,
    execute: async (chatId, callId, raw) => {
      calls.push(raw);
      return JSON.stringify(answer);
    },
  };
}

const settled = () => new Promise((done) => setTimeout(done, 20));

test("cookie export writes a 0600 file and answers only count and path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "graft-cookie-export-"));
  const out = join(dir, "cookies.json");
  const cookies = [{ domain: ".example.com", name: "sid", value: SECRET, path: "/" }];
  const fake = browser({ value: { cookies, count: 1 } });
  const ws = socket();
  const request = {
    kind: "core.browser.run",
    requestId: randomUUID(),
    session: "cookie-export",
    code: "null",
    cookieExport: { domain: "example.com", out },
  };
  assert.equal(handleBrowserRun(ws, request, fake, dir), true);
  await settled();

  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.calls[0].codeCell.cookieExport, { domain: "example.com" });
  assert.match(
    fake.calls[0].codeCell.code,
    /browser\.cookies\.list\(\{domain: "example\.com", values: true\}\)/,
  );

  assert.equal(ws.sent.length, 1);
  assert.ok(!ws.sent[0].includes(SECRET), "the reply must not carry cookie values");
  const reply = JSON.parse(ws.sent[0]);
  assert.equal(reply.requestId, request.requestId);
  assert.deepEqual(reply.value, { count: 1, path: out });
  assert.equal(reply.output, undefined);

  if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), { cookies, count: 1 });
});

test("cookie export refuses a relative path and writes nothing", async () => {
  const fake = browser({ value: { cookies: [{ value: SECRET }], count: 1 } });
  const ws = socket();
  const request = {
    kind: "core.browser.run",
    requestId: randomUUID(),
    session: "cookie-export",
    code: "null",
    cookieExport: { domain: "example.com", out: "relative.json" },
  };
  handleBrowserRun(ws, request, fake, "/tmp");
  await settled();
  assert.equal(fake.calls.length, 0);
  assert.match(JSON.parse(ws.sent[0]).error, /absolute out path/);
});

test("a plain run never asks for raw cookies", async () => {
  const fake = browser({ value: 2 });
  const ws = socket();
  handleBrowserRun(
    ws,
    { kind: "core.browser.run", requestId: randomUUID(), session: "s", code: "1 + 1" },
    fake,
    "/tmp",
  );
  await settled();
  assert.equal(fake.calls[0].codeCell.cookieExport, undefined);
  assert.equal(JSON.parse(ws.sent[0]).value, 2);
});

test("cookie export answers with a timeout error when the browser never returns the list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "graft-cookie-export-"));
  const out = join(dir, "cookies.json");
  let aborted = false;
  const stuck = {
    execute: (chatId, callId, raw, signal) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("cancelled"));
        });
      }),
  };
  const ws = socket();
  const request = {
    kind: "core.browser.run",
    requestId: randomUUID(),
    session: "cookie-export",
    code: "null",
    timeoutMs: 1000,
    cookieExport: { domain: "example.com", out },
  };
  const started = Date.now();
  handleBrowserRun(ws, request, stuck, dir);
  while (ws.sent.length === 0 && Date.now() - started < 20_000)
    await new Promise((done) => setTimeout(done, 50));
  assert.equal(ws.sent.length, 1, "the client must get an answer, not silence");
  const reply = JSON.parse(ws.sent[0]);
  assert.equal(reply.requestId, request.requestId);
  assert.equal(reply.error, "COOKIE_EXPORT_TIMEOUT");
  assert.ok(aborted, "the stuck cell is cancelled");
  assert.throws(() => statSync(out), "nothing is written");
});
