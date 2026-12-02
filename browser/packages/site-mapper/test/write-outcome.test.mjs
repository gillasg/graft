import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyWrite } from "../dist/write-outcome.js";
import { runAbility, saveAbility } from "../dist/abilities.js";

test("a configured read-back that finds the change is done", () => {
  const verdict = verifyWrite({ readBack: { ok: true }, status: 200 });
  assert.equal(verdict.status, "done");
  assert.match(verdict.reason, /read back/i);
});

test("a configured read-back that finds nothing is not_done", () => {
  const verdict = verifyWrite({ readBack: { ok: false, missing: ["title", "price"] } });
  assert.equal(verdict.status, "not_done");
  assert.match(verdict.reason, /title, price/);
});

test("a 4xx refuses the write even when the body says nothing", () => {
  for (const status of [400, 401, 403, 409, 422, 429]) {
    const verdict = verifyWrite({ status, body: { message: "nope" } });
    assert.equal(verdict.status, "not_done", String(status));
    assert.equal(verdict.evidence, `status: ${status}`);
  }
});

test("a 5xx may have landed before the error, so it is unknown", () => {
  const verdict = verifyWrite({ status: 500 });
  assert.equal(verdict.status, "unknown");
  assert.match(verdict.reason, /may have landed/);
});

test("an ambiguous 200 with an error payload is not_done", () => {
  const error = verifyWrite({ status: 200, body: { ok: false, error: "item is out of stock" } });
  assert.equal(error.status, "not_done");
  assert.match(error.reason, /out of stock/);
  const errors = verifyWrite({ status: 200, body: { errors: [{ field: "email" }] } });
  assert.equal(errors.status, "not_done");
  const status = verifyWrite({ status: 200, body: { status: "failed" } });
  assert.equal(status.status, "not_done");
});

test("an explicit success marker is done", () => {
  for (const body of [
    { ok: true },
    { success: true },
    { created: true },
    { status: "success" },
    { id: 42 },
    { data: {}, insertedId: "abc" },
  ]) {
    assert.equal(verifyWrite({ status: 201, body }).status, "done", JSON.stringify(body));
  }
});

test("a silent 2xx is unknown, never done", () => {
  const verdict = verifyWrite({ status: 200, body: { message: "thanks" } });
  assert.equal(verdict.status, "unknown");
  assert.match(verdict.reason, /read the site back/);
});

test("a URL change counts as done when nothing else says otherwise", () => {
  const verdict = verifyWrite({
    urlBefore: "https://shop.test/cart",
    urlAfter: "https://shop.test/orders/9",
  });
  assert.equal(verdict.status, "done");
  assert.match(verdict.evidence, /orders\/9/);
});

test("no signals at all is unknown with a read-back instruction", () => {
  const verdict = verifyWrite({});
  assert.equal(verdict.status, "unknown");
  assert.match(verdict.reason, /read the site back/);
});

async function withHome(run) {
  const root = await mkdtemp(join(tmpdir(), "write-outcome-"));
  const previous = process.env.SITE_TO_API_HOME;
  process.env.SITE_TO_API_HOME = root;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.SITE_TO_API_HOME;
    else process.env.SITE_TO_API_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
}

function writeAbility() {
  return {
    name: "place-order",
    site: "shop.test",
    kind: "write",
    inputs: { type: "object", properties: {} },
    ways: [{ kind: "api", operation: "order" }],
    options: {},
    stats: { runs: 0, failures: 0 },
    createdBy: "agent",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

test("a write ability result carries the verdict the response supports", async () => {
  await withHome(async () => {
    await saveAbility(writeAbility());
    const done = await runAbility(
      "shop.test",
      "place-order",
      {},
      {
        host: { call: async () => ({ ok: true, id: 9 }) },
      },
    );
    assert.deepEqual(done.writeOutcome?.status, "done");
    const stuck = await runAbility(
      "shop.test",
      "place-order",
      {},
      {
        host: { call: async () => ({ ok: false, error: "payment declined" }) },
      },
    );
    assert.deepEqual(stuck.writeOutcome?.status, "not_done");
    assert.match(stuck.writeOutcome?.reason ?? "", /payment declined/);
    const silent = await runAbility(
      "shop.test",
      "place-order",
      {},
      {
        host: { call: async () => ({ message: "thanks" }) },
      },
    );
    assert.equal(silent.writeOutcome?.status, "unknown");
  });
});
