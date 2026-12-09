import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
test("stdio: malformed JSON gets JSON-RPC -32700 Parse error", async () => {
  const child = spawn(process.execPath, [cli, "mcp"], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      GRAFT_DATA_DIR: join(tmpdir(), "graft-mcp-parse-" + process.pid),
      SITE_TO_API_HOME: join(tmpdir(), "graft-mcp-parse-sites-" + process.pid),
    },
  });
  const line = await new Promise((resolve, reject) => {
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index >= 0) resolve(buffer.slice(0, index));
    });
    child.on("error", reject);
    child.stdin.write("{not json\n");
  });
  child.kill();
  const reply = JSON.parse(line);
  assert.equal(reply.id, null);
  assert.equal(reply.error.code, -32700);
  assert.equal(reply.error.message, "Parse error");
});
