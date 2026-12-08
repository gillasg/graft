import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saveAbility } from "../dist/abilities.js";
import { forgetRemix, listRemixes, runRemix, saveRemix } from "../dist/remixes.js";

async function withHome(run) {
  const root = await mkdtemp(join(tmpdir(), "remixes-"));
  const previous = process.env.SITE_TO_API_HOME;
  process.env.SITE_TO_API_HOME = root;
  try {
    return await run(root);
  } finally {
    if (previous === undefined) delete process.env.SITE_TO_API_HOME;
    else process.env.SITE_TO_API_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
}

function ability(site, name, kind = "read") {
  return {
    name,
    site,
    kind,
    inputs: { type: "object", properties: {} },
    ways: [{ kind: "api", operation: name, params: {} }],
    options: {},
    stats: { runs: 0, failures: 0 },
    createdBy: "agent",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const answers = {
  "a.example prices": [{ item: "pen", price: 2 }],
  "b.example prices": [{ item: "pen", price: 3 }],
};
const runner = async (site, name) => {
  const answer = answers[`${site} ${name}`];
  if (!answer) throw new Error(`down: ${site}`);
  return { data: answer };
};

async function seed() {
  await saveAbility(ability("a.example", "prices"));
  await saveAbility(ability("b.example", "prices"));
  await saveAbility(ability("c.example", "prices"));
  await saveAbility(ability("a.example", "order", "write"));
}

const parts = [
  { site: "a.example", ability: "prices", label: "A" },
  { site: "b.example", ability: "prices", label: "B" },
];

test("a remix combines its abilities by pattern", () =>
  withHome(async () => {
    await seed();
    await saveRemix({ name: "Pen prices", pattern: "aggregate", parts });
    await saveRemix({ name: "pen-compare", pattern: "compare", parts });
    await saveRemix({
      name: "pen-status",
      pattern: "status",
      parts: [...parts, { site: "c.example", ability: "prices", label: "C" }],
    });
    await saveRemix({ name: "pen-digest", pattern: "digest", parts, schedule: "daily 09:00" });
    assert.equal((await listRemixes()).length, 4);
    assert.deepEqual((await runRemix("Pen prices", runner)).view, [
      { source: "A", item: "pen", price: 2 },
      { source: "B", item: "pen", price: 3 },
    ]);
    assert.deepEqual((await runRemix("pen-compare", runner)).view, {
      A: answers["a.example prices"],
      B: answers["b.example prices"],
    });
    assert.deepEqual((await runRemix("pen-status", runner)).view, [
      "ok A",
      "ok B",
      "failing C: down: c.example",
    ]);
    assert.equal((await runRemix("pen-digest", runner)).view, "A: 1 item\nB: 1 item");
    assert.equal(await forgetRemix("pen-digest"), true);
    await assert.rejects(runRemix("pen-digest", runner), /NOT_FOUND/);
  }));

test("only an action remix may change things, and its steps stop at the first failure", () =>
  withHome(async () => {
    await seed();
    const order = { site: "a.example", ability: "order" };
    await assert.rejects(saveRemix({ name: "x", pattern: "compare", parts: [order] }), /action/);
    await assert.rejects(
      saveRemix({ name: "x", pattern: "status", parts: [{ site: "a.example", ability: "nope" }] }),
      /ABILITY_UNKNOWN/,
    );
    await saveRemix({
      name: "buy",
      pattern: "action",
      parts: [{ site: "c.example", ability: "prices" }, order],
    });
    const ran = [];
    const run = await runRemix("buy", async (site, name) => {
      ran.push(name);
      throw new Error("down");
    });
    assert.deepEqual(ran, ["prices"]);
    assert.deepEqual(run.view, { done: 0, of: 1 });
  }));
