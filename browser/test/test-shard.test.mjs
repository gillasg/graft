// The shard plan is what keeps CI honest: every browser e2e file must run on exactly one shard,
// the plan must not depend on machine or run order, and the measured weights must name real files.
import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseShard, selectShard } from "../scripts/test-shard.mjs";

const browser = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const weights = JSON.parse(readFileSync(resolve(browser, "scripts/test-weights.json"), "utf8"));

test("--shard accepts only a 1-indexed index inside the total", () => {
  assert.deepEqual(parseShard(["--shard=2/9"]), { index: 2, total: 9 });
  assert.equal(parseShard([]), null);
  for (const bad of ["--shard", "--shard=0/2", "--shard=3/2", "--shard=1/0", "--shard=a/b"]) {
    assert.throws(() => parseShard([bad]), /invalid/);
  }
});

test("every browser e2e file runs on exactly one shard", () => {
  const files = globSync("test/*.e2e.test.mjs", { cwd: browser }).sort();
  assert.ok(files.length > 40, `found ${files.length} e2e files`);
  for (const total of [2, 8, 11]) {
    const seen = files.flatMap((_, index) => selectShard(files, { index: index + 1, total }));
    assert.deepEqual([...seen].sort(), files, `total ${total} covers every file once`);
  }
});

test("the same input always gives the same shard", () => {
  const files = globSync("test/*.e2e.test.mjs", { cwd: browser });
  const once = selectShard(files, { index: 3, total: 11 });
  const twice = selectShard([...files].reverse(), { index: 3, total: 11 });
  assert.deepEqual(once, twice);
});

test("an unknown file still lands on a shard", () => {
  const files = ["test/known.e2e.test.mjs", "test/never-measured.e2e.test.mjs"];
  const seen = [1, 2].flatMap((index) => selectShard(files, { index, total: 2 }));
  assert.deepEqual([...seen].sort(), files);
});

test("every measured weight names a file that will run", () => {
  const files = new Set(
    globSync("test/*.e2e.test.mjs", { cwd: browser }).map((file) => file.split("/").pop()),
  );
  for (const name of Object.keys(weights)) {
    assert.ok(files.has(name), `${name} is measured but no longer exists`);
  }
  for (const file of files) {
    assert.equal(typeof weights[file], "number", `${file} has no measurement`);
  }
});
