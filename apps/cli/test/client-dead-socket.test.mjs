// A daemon that drops the socket mid-request (a restart, a crash) must fail the waiting command
// at once with a reason, never leave `graft cookies export --raw` or `session detach` silent.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";

test("a dropped daemon socket fails a pending browser run immediately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "graft-client-"));
  chmodSync(dir, 0o700);
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address();
  writeFileSync(
    join(dir, "core-connection.json"),
    JSON.stringify({ endpoint: `ws://127.0.0.1:${port}`, token: "t" }),
  );
  server.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const message = JSON.parse(String(raw));
      if (message.kind === "core.hello") ws.send(JSON.stringify({ kind: "core.ready" }));
      // The run arrives and the daemon goes away without answering.
      if (message.kind === "core.browser.run") ws.terminate();
    });
  });
  process.env.GRAFT_DATA_DIR = dir;
  const { GraftClient } = await import("../dist/client.js");
  const client = await GraftClient.connect();
  const started = Date.now();
  await assert.rejects(
    client.browserRun({
      code: "null",
      session: "cookie-export",
      timeoutMs: 30_000,
      cookieExport: { domain: "example.com", out: join(dir, "c.json") },
    }),
    /closed the connection/,
  );
  assert.ok(Date.now() - started < 5_000, "fails at once, not after the 60 s timer");
  client.close();
  server.close();
});
