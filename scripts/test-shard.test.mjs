// The shard plan is what keeps CI honest: every fast test file must run on exactly one shard,
// the plan must not depend on machine or run order, and the measured weights must name real files.
import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseShard, selectShard } from "./test-shard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const weights = JSON.parse(readFileSync(resolve(root, "scripts/test-weights.json"), "utf8"));
const launchesBrowser = (file) =>
  /\.e2e\./.test(file) ||
  /browser-fixture-helper|CHROME_PATH|chrome-for-testing/.test(
    readFileSync(resolve(root, file), "utf8"),
  );

test("--shard accepts only a 1-indexed index inside the total", () => {
  assert.deepEqual(parseShard(["--shard=2/2"]), { index: 2, total: 2 });
  assert.equal(parseShard([]), null);
  for (const bad of ["--shard", "--shard=0/2", "--shard=3/2", "--shard=1/0", "--shard=a/b"]) {
    assert.throws(() => parseShard([bad]), /invalid/);
  }
});

test("every fast root test file runs on exactly one shard", () => {
  const files = [
    ...globSync("apps/*/test/*.test.mjs", { cwd: root }),
    ...globSync("packages/*/test/*.test.mjs", { cwd: root }),
    ...globSync("scripts/**/*.test.mjs", { cwd: root }),
    ...globSync("benchmarks/*.test.mjs", { cwd: root }),
  ]
    .filter((file) => !launchesBrowser(file))
    .sort();
  assert.ok(files.length > 100, `found ${files.length} fast files`);
  for (const total of [2, 5]) {
    const seen = files.flatMap((_, index) => selectShard(files, { index: index + 1, total }));
    assert.deepEqual([...seen].sort(), files, `total ${total} covers every file once`);
  }
});

test("the same input always gives the same shard", () => {
  const files = globSync("apps/*/test/*.test.mjs", { cwd: root });
  const once = selectShard(files, { index: 1, total: 2 });
  const twice = selectShard([...files].reverse(), { index: 1, total: 2 });
  assert.deepEqual(once, twice);
});

test("an unknown file still lands on a shard", () => {
  const files = ["scripts/new.test.mjs", "scripts/older.test.mjs"];
  const seen = [1, 2].flatMap((index) => selectShard(files, { index, total: 2 }));
  assert.deepEqual([...seen].sort(), files);
});

test("every measured weight names a file that will run", () => {
  const known = new Set([
    ...globSync("apps/*/test/*.test.mjs", { cwd: root }),
    ...globSync("packages/*/test/*.test.mjs", { cwd: root }),
    ...globSync("scripts/**/*.test.mjs", { cwd: root }),
    ...globSync("benchmarks/*.test.mjs", { cwd: root }),
  ]);
  for (const name of Object.keys(weights)) {
    assert.ok(known.has(name), `${name} is measured but no longer exists`);
  }
});
