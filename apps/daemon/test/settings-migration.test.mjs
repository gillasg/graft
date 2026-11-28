import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateGraftSettings } from "../dist/settings-migration.js";

test("Graft's old blocked list merges into browserkit's home; old password-manager files go", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "graft-settings-migration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "graft");
  const home = join(root, "browserkit");
  await mkdir(data, { recursive: true });
  await writeFile(
    join(data, "password-manager.json"),
    JSON.stringify({ provider: "old-manager", session: "old-session" }),
  );
  await writeFile(
    join(data, "site-rules.json"),
    JSON.stringify({ blocked: ["bank.example", "mail.example"] }),
  );
  const previous = process.env.BROWSERKIT_HOME;
  process.env.BROWSERKIT_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previous;
  });

  await migrateGraftSettings(data);

  // The old external password-manager setup held a session key: it is removed everywhere.
  await assert.rejects(readFile(join(home, "password-manager.json"), "utf8"));
  await assert.rejects(readFile(join(data, "password-manager.json"), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(join(home, "site-rules.json"), "utf8")), {
    blocked: ["bank.example", "mail.example"],
  });
  // The old blocked list is left for the user; nothing reads it again.
  assert.ok(await readFile(join(data, "site-rules.json"), "utf8"));
});
