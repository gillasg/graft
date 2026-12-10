import assert from "node:assert/strict";
import test from "node:test";
import { classifyTriage, gradeCase, gradeRequirement, gradeRun } from "./grading.mjs";

const cartCase = {
  id: "cart-add",
  requirements: [
    { id: "item-in-cart", check: { kind: "contains", text: "Ceramic Mug", source: "dom" } },
    { id: "qty-two", check: { kind: "fieldEquals", path: "cart.quantity", equals: 2 } },
    {
      id: "checkout-posted",
      check: { kind: "traceHas", match: { method: "POST", urlIncludes: "/cart" } },
    },
    { id: "no-error-banner", check: { kind: "notContains", text: "something went wrong" } },
  ],
};

const goodArtifacts = {
  dom: { url: "https://shop.test/cart", text: "Cart\nCeramic Mug x2\nTotal $24" },
  result: { cart: { quantity: 2 } },
  trace: {
    events: [{ op: "fetch", method: "POST", url: "https://shop.test/cart/add", status: 200 }],
  },
};

test("per-requirement grading: every requirement passes against final DOM, result and trace", () => {
  const graded = gradeCase(cartCase, goodArtifacts);
  assert.equal(graded.ok, true);
  assert.equal(graded.passed, 4);
  assert.deepEqual(
    graded.requirements.map((r) => [r.id, r.ok]),
    [
      ["item-in-cart", true],
      ["qty-two", true],
      ["checkout-posted", true],
      ["no-error-banner", true],
    ],
  );
  assert.equal(graded.triage, null);
});

test("per-requirement grading: one unmet requirement fails only that requirement", () => {
  const graded = gradeCase(cartCase, {
    ...goodArtifacts,
    result: { cart: { quantity: 1 } },
  });
  assert.equal(graded.ok, false);
  assert.deepEqual(
    graded.requirements.map((r) => [r.id, r.ok]),
    [
      ["item-in-cart", true],
      ["qty-two", false],
      ["checkout-posted", true],
      ["no-error-banner", true],
    ],
  );
  assert.match(graded.requirements[1].detail, /cart\.quantity is 1/);
});

test("gradeRequirement covers url, fieldExists, matches, traceAbsent and screenshot sources", () => {
  const artifacts = {
    url: "https://shop.test/order/42",
    screenshot: { ocr: "Order confirmed number 42" },
    result: { order: { total: 24 } },
    trace: { events: [{ op: "navigate", url: "https://shop.test/order/42", status: 200 }] },
  };
  assert.equal(
    gradeRequirement({ id: "u", check: { kind: "urlIncludes", text: "/order/" } }, artifacts).ok,
    true,
  );
  assert.equal(
    gradeRequirement({ id: "f", check: { kind: "fieldExists", path: "order.total" } }, artifacts)
      .ok,
    true,
  );
  assert.equal(
    gradeRequirement({ id: "f2", check: { kind: "fieldExists", path: "order.nope" } }, artifacts)
      .ok,
    false,
  );
  assert.equal(
    gradeRequirement(
      { id: "s", check: { kind: "matches", pattern: "order confirmed", source: "screenshot" } },
      artifacts,
    ).ok,
    true,
  );
  assert.equal(
    gradeRequirement(
      { id: "t", check: { kind: "traceAbsent", match: { urlIncludes: "/pay" } } },
      artifacts,
    ).ok,
    true,
  );
  assert.equal(
    gradeRequirement(
      { id: "c", check: { kind: "fieldContains", path: "order", text: "24" } },
      artifacts,
    ).ok,
    true,
  );
});

test("gradeRun keeps the legacy whole-task fields and adds requirement + triage rollups", () => {
  const report = gradeRun([
    { evalCase: cartCase, artifacts: goodArtifacts },
    {
      evalCase: {
        id: "blocked",
        requirements: [{ id: "r", check: { kind: "contains", text: "Welcome" } }],
      },
      artifacts: { dom: { text: "Just a moment... verify you are human" } },
    },
  ]);
  assert.deepEqual(
    {
      ok: report.ok,
      total: report.total,
      passed: report.passed,
      failed: report.failed,
      passRate: report.passRate,
    },
    { ok: false, total: 2, passed: 1, failed: 1, passRate: 0.5 },
  );
  assert.equal(report.requirements.total, 5);
  assert.equal(report.cases[1].triage, "site");
  assert.equal(report.triageCounts.site, 1);
});

test("triage: malformed case is 'case' (no requirements, duplicate ids, unknown kind)", () => {
  assert.equal(gradeCase({ id: "x" }, {}).triage, "case");
  assert.equal(
    gradeCase(
      {
        id: "x",
        requirements: [
          { id: "a", check: { kind: "contains", text: "y" } },
          { id: "a", check: { kind: "contains", text: "z" } },
        ],
      },
      {},
    ).triage,
    "case",
  );
  assert.equal(
    gradeCase({ id: "x", requirements: [{ id: "a", check: { kind: "vibes" } }] }, {}).triage,
    "case",
  );
});

test("triage: missing evidence source is 'judge', not a playbook failure", () => {
  const graded = gradeCase(
    {
      id: "shot",
      requirements: [{ id: "r", check: { kind: "contains", text: "Done", source: "screenshot" } }],
    },
    { dom: { text: "nothing about done" } },
  );
  assert.equal(graded.ok, false);
  assert.equal(graded.triage, "judge");
  assert.match(graded.triageReason, /missing evidence source: screenshot/);
});

test("triage: a case that flips across repeated runs is 'flake'", () => {
  const graded = gradeCase(
    cartCase,
    { ...goodArtifacts, result: { cart: { quantity: 1 } } },
    {
      history: [
        { caseId: "cart-add", ok: true },
        { caseId: "cart-add", ok: false },
      ],
    },
  );
  assert.equal(graded.triage, "flake");
  const flagged = gradeCase(cartCase, {
    ...goodArtifacts,
    result: { cart: { quantity: 1 } },
    flake: true,
  });
  assert.equal(flagged.triage, "flake");
});

test("triage: site wall / HTTP 403 is 'site'; a genuinely unmet requirement is 'playbook'", () => {
  const wall = gradeCase(
    { id: "w", requirements: [{ id: "r", check: { kind: "contains", text: "Dashboard" } }] },
    {
      dom: { text: "Access denied" },
      trace: { events: [{ op: "fetch", url: "https://x.test/", status: 403 }] },
    },
  );
  assert.equal(wall.triage, "site");

  const unmet = gradeCase(cartCase, { ...goodArtifacts, result: { cart: { quantity: 1 } } });
  assert.equal(unmet.triage, "playbook");

  const playbookError = gradeCase(cartCase, {
    ...goodArtifacts,
    result: { cart: { quantity: 1 } },
    playbookError: "ability search returned []",
  });
  assert.equal(playbookError.triage, "playbook");
  assert.match(playbookError.triageReason, /search returned/);
});

test("triage is a single cause: case beats flake beats judge beats site", () => {
  const malformedAndFlaky = gradeCase(
    { id: "x" },
    { flake: true },
    {
      history: [{ caseId: "x", ok: true }],
    },
  );
  assert.equal(malformedAndFlaky.triage, "case");
  assert.equal(
    classifyTriage({
      evalCase: cartCase,
      artifacts: { judgeError: true, siteBlocked: true, flake: true },
      grades: [{ id: "item-in-cart", ok: false }],
    }).cause,
    "flake",
  );
  assert.equal(
    classifyTriage({
      evalCase: cartCase,
      artifacts: { siteBlocked: true },
      grades: [{ id: "item-in-cart", ok: false, missingSource: "screenshot", detail: "missing" }],
    }).cause,
    "judge",
  );
});
