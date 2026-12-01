import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { saveAbility } from "../dist/abilities.js";
import { autoSaveBlocker } from "../dist/ability-autosave.js";
import { savedCapturesPath, testSavedCaptures } from "../dist/ability-saved-test.js";
import { testAllAbilities } from "../dist/ability-test-all.js";
import { PROTECTED_MARKER } from "../dist/protected-marker.js";

async function withHome(run) {
  const root = await mkdtemp(join(tmpdir(), "wired-pr89-"));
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

const URL_ = "https://shop.example/api/search?q=tea";
const fetchWay = {
  kind: "script",
  runtime: "node",
  code: `void inputs.q; const r = await fetch("https://shop.example/api/search?q=" + inputs.q); const j = await r.json(); return { title: j.items[0].title };`,
};
const pageWay = {
  kind: "page",
  url: "https://shop.example/",
  extractor: "return { title: /<h1>(.*?)<\\/h1>/.exec(html)[1] };",
};

function ability(overrides = {}) {
  const now = new Date().toISOString();
  return {
    name: "search",
    site: "shop.example",
    description: "Find the first title",
    kind: "read",
    inputs: { type: "object", properties: { q: { type: "string" } } },
    outputs: { type: "object", properties: { title: { type: "string" } } },
    ways: [fetchWay, pageWay],
    tests: [],
    options: {},
    stats: { runs: 0, failures: 0 },
    createdBy: "user",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const exchange = (body, bodyState = "whole") => ({
  url: URL_,
  status: 200,
  headers: { "content-type": "application/json" },
  body,
  bodyState,
});

test("saved HTTP and DOM captures replay offline against the ability's own ways", async () => {
  const results = await testSavedCaptures(ability(), {
    http: [
      {
        name: "ok",
        inputs: { q: "tea" },
        exchanges: [exchange('{"items":[{"title":"Tea"}]}')],
        expect: { title: "Tea" },
      },
      {
        name: "drift",
        inputs: { q: "tea" },
        exchanges: [exchange('{"items":[{"title":"Coffee"}]}')],
        expect: { title: "Tea" },
      },
      {
        name: "cut",
        inputs: { q: "tea" },
        exchanges: [exchange('{"items":[', "truncated")],
        expect: { title: "Tea" },
      },
      {
        name: "masked",
        inputs: { q: "tea" },
        exchanges: [exchange("***", "masked")],
        expect: { title: "Tea" },
      },
      {
        name: "missing",
        inputs: { q: "milk" },
        exchanges: [exchange("{}")],
        expect: { title: "Milk" },
      },
    ],
    dom: [{ name: "page", html: "<h1>Tea</h1>", expect: { title: "Tea" } }],
  });
  const by = Object.fromEntries(results.map((item) => [item.name, item.status]));
  assert.deepEqual(by, {
    ok: "passed",
    drift: "failed",
    cut: "not_checked",
    masked: "not_checked",
    missing: "not_checked",
    page: "passed",
  });
});

test("a way with no offline runner is not_checked, never passed", async () => {
  const results = await testSavedCaptures(ability({ ways: [{ kind: "api", operation: "x" }] }), {
    http: [{ inputs: {}, exchanges: [], expect: {} }],
    dom: [{ html: "<p>x</p>", expect: {} }],
  });
  assert.deepEqual(
    results.map((item) => item.status),
    ["not_checked", "not_checked"],
  );
});

test("abilities test --all runs saved captures and fails the row on drift", async () => {
  await withHome(async () => {
    await saveAbility(ability(), { check: false });
    const path = savedCapturesPath("shop.example", "search");
    await mkdir(dirname(path), { recursive: true });
    const captures = (title) => ({
      http: [
        {
          inputs: { q: "tea" },
          exchanges: [exchange(`{"items":[{"title":"${title}"}]}`)],
          expect: { title: "Tea" },
        },
      ],
    });
    await writeFile(path, JSON.stringify(captures("Tea")));
    let [row] = await testAllAbilities({ sites: ["shop.example"] });
    assert.equal(row.ok, true);
    assert.deepEqual(row.offline, { passed: 1, failed: 0, notChecked: 0 });
    await writeFile(path, JSON.stringify(captures("Coffee")));
    [row] = await testAllAbilities({ sites: ["shop.example"] });
    assert.equal(row.ok, false);
    assert.match(row.error, /offline/);
  });
});

test("an ability whose ways or tests carry a protected answer is never saved", async () => {
  await withHome(async () => {
    const leaky = { ...fetchWay, code: `${fetchWay.code} // ${PROTECTED_MARKER}abc` };
    await assert.rejects(
      saveAbility(ability({ ways: [leaky] }), { check: false }),
      /PROTECTED_ANSWER/,
    );
    const tests = [{ inputs: { q: `${PROTECTED_MARKER}abc` }, expect: { title: "Tea" } }];
    await assert.rejects(saveAbility(ability({ tests }), { check: false }), /PROTECTED_ANSWER/);
  });
});

test("auto-save skips a run that used a protected answer", () => {
  const run = {
    site: "shop.example",
    request: "search for tea",
    code: `await bu.fill("#otp", "${PROTECTED_MARKER}abc")`,
    ok: true,
  };
  assert.equal(autoSaveBlocker(run), "the run used a protected answer");
});
