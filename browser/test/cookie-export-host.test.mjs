// When an app supplies the browser (Graft's CLI over its daemon), `cookies export --raw` and
// `session detach` go through the host's own cookie file export instead of failing with
// "needs browserkit's own bridge", and the export finishes before any cookie is cleared.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configureCliHost } from "../apps/bridge/dist/host.js";
import { sessionCommand } from "../apps/bridge/dist/commands/site-keep.js";

test("session detach exports through the host first, then clears", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bk-detach-"));
  const out = join(dir, "session.json");
  const steps = [];
  configureCliHost({
    exportCookiesToFile: async (domain, path) => {
      steps.push(["export", domain, path]);
      writeFileSync(path, '{"cookies":[],"count":0}\n', { mode: 0o600 });
      return { count: 3, path };
    },
    runInBrowser: async (code) => {
      steps.push(["run", code.includes("browser.cookies.clear") ? "clear" : code]);
      return { cleared: 3, reloaded: 0 };
    },
  });
  t.after(() => configureCliHost(undefined));
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const code = await sessionCommand.run({
      positional: ["detach"],
      flags: { domain: "example.com", out },
    });
    assert.equal(code, 0);
  } finally {
    process.stdout.write = write;
  }
  assert.deepEqual(steps, [
    ["export", "example.com", out],
    ["run", "clear"],
  ]);
});
