import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { metered, TOOL_USAGE_FILE, usageLine } from "../dist/usage-ledger.js";

const model = { provider: "google", id: "gemini-4-hydrogen" };

test("a site_mapper build's model call records its token usage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-"));
  const reply = {
    content: [],
    usage: { input: 1200, output: 80, cacheRead: 5000, cacheWrite: 0, cost: { total: 0.0021 } },
  };
  assert.equal(await metered(dir, "site_mapper", model, Promise.resolve(reply)), reply);
  await metered(dir, "site_mapper", model, Promise.resolve(reply));
  const lines = (await readFile(join(dir, TOOL_USAGE_FILE), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual(
    { ...lines[0], at: undefined },
    {
      at: undefined,
      source: "site_mapper",
      provider: "google",
      model: "gemini-4-hydrogen",
      input: 1200,
      cacheRead: 5000,
      cacheWrite: 0,
      output: 80,
      cost: 0.0021,
    },
  );
});

test("a reply with no usage writes nothing, and a failed call is not swallowed", async () => {
  assert.equal(usageLine("site_mapper", model, { content: [] }), undefined);
  await assert.rejects(
    metered(tmpdir(), "site_mapper", model, Promise.reject(new Error("boom"))),
    /boom/,
  );
});
