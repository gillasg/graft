// The unit shard runner must not lose a suite: every command in `test` either runs through the
// engine deal or appears whole in the suite table, and each suite is placed on a real shard.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ENGINE_TEST, SUITES } from "../scripts/run-unit-shard.mjs";

const browser = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { scripts } = JSON.parse(readFileSync(resolve(browser, "package.json"), "utf8"));

test("every suite in the test script runs on a shard", () => {
  const commands = scripts.test.split(" && ").map((part) => part.replaceAll('"', "").trim());
  const covered = new Set(
    [ENGINE_TEST, ...SUITES.map((suite) => suite.argv)].map((argv) => argv.join(" ")),
  );
  for (const command of commands) {
    assert.ok(covered.has(command), `no shard runs ${command}`);
  }
});

test("each package suite is placed on an existing shard", () => {
  for (const suite of SUITES) {
    assert.ok(
      suite.shard === 1 || suite.shard === 2,
      `${suite.argv.join(" ")} has shard ${suite.shard}`,
    );
  }
});
