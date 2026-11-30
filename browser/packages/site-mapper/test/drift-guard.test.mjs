import assert from "node:assert/strict";
import test from "node:test";
import {
  classifySiteFailure,
  detectDrift,
  driftSnapshot,
  shouldRepair,
  validateRepairContract,
  writeRepairAction,
} from "../dist/index.js";

test("429, 503 and Retry-After are site_unavailable, never repairable", () => {
  for (const evidence of [
    { httpStatus: 429 },
    { httpStatus: 503 },
    { httpStatus: 502 },
    { httpStatus: 200, headers: { "Retry-After": "30" } },
  ]) {
    const verdict = classifySiteFailure(evidence);
    assert.equal(verdict.kind, "site_unavailable", JSON.stringify(evidence));
    assert.equal(verdict.repairable, false);
    assert.equal(shouldRepair(verdict, { drifted: true }), false);
  }
});

test("a Cloudflare throttle page is site_unavailable", () => {
  const body = "<html><title>Just a moment...</title><div id=cf-error-details>Error 1015</div>";
  assert.equal(classifySiteFailure({ httpStatus: 200, body }).kind, "site_unavailable");
});

test("an outage page mid-session after pages loaded is called throttling", () => {
  const body = "<h1>Service temporarily unavailable</h1>" + "x".repeat(5000);
  const verdict = classifySiteFailure({ httpStatus: 200, body, loadedEarlier: true });
  assert.equal(verdict.kind, "site_unavailable");
  assert.match(verdict.reason, /throttling/);
  // A long healthy page that merely mentions maintenance is not an outage.
  assert.equal(classifySiteFailure({ httpStatus: 200, body }).kind, "ok");
});

test("signed-out and broken are told apart; only broken is repairable", () => {
  assert.equal(classifySiteFailure({ httpStatus: 401 }).kind, "signed_out");
  assert.equal(shouldRepair(classifySiteFailure({ httpStatus: 403 })), false);
  const broken = classifySiteFailure({ httpStatus: 404, body: "not found" });
  assert.equal(broken.kind, "broken");
  assert.equal(shouldRepair(broken), true);
  assert.equal(shouldRepair(classifySiteFailure({ httpStatus: 200 })), false);
});

test("detectDrift flags silent emptying and dropped fields", () => {
  const baseline = { rowCounts: [12, 9, 0], requiredFields: ["title", "date"] };
  const empty = detectDrift(baseline, []);
  assert.equal(empty.drifted, true);
  assert.equal(empty.emptied, true);
  const renamed = detectDrift(baseline, [{ title: "a", published: "x" }]);
  assert.deepEqual(renamed.missingFields, ["date"]);
  assert.equal(renamed.drifted, true);
  assert.equal(detectDrift(baseline, [{ title: "a", date: "b" }]).drifted, false);
  assert.equal(detectDrift({ rowCounts: [0], requiredFields: [] }, []).drifted, false);
});

test("driftSnapshot keeps original and failing calls and repairs drift on a 200", () => {
  const original = { input: { q: 1 }, httpStatus: 200, body: "[1]", capturedAt: "t0" };
  const failing = { input: { q: 1 }, httpStatus: 200, body: "[]", capturedAt: "t1" };
  const drift = detectDrift({ rowCounts: [1], requiredFields: [] }, []);
  const snap = driftSnapshot("listItems", original, failing, drift);
  assert.equal(snap.original.body, "[1]");
  assert.equal(snap.failing.body, "[]");
  assert.equal(shouldRepair(snap.verdict, snap.drift), true);
});

const contract = () => ({
  site: "example.com",
  effect: "read",
  requiresLogin: true,
  inputs: { q: { type: "string", required: true }, sort: { type: "string", enum: ["new", "old"] } },
  outputs: { title: { type: "string", required: true }, date: { type: "string" } },
});

test("repair may add and tighten outputs", () => {
  const after = contract();
  after.outputs.url = { type: "string" };
  after.outputs.date.required = true;
  assert.deepEqual(validateRepairContract(contract(), after), {
    ok: true,
    violations: [],
    weakened: [],
  });
});

test("repair refuses dropping or loosening outputs without a written reason", () => {
  const after = contract();
  delete after.outputs.date;
  after.outputs.title.required = false;
  const refused = validateRepairContract(contract(), after);
  assert.equal(refused.ok, false);
  assert.equal(refused.violations.length, 2);
  const allowed = validateRepairContract(contract(), after, {
    outputObligationWeakenedReason: "site removed the date column",
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.weakened.length, 2);
});

test("repair never widens inputs or changes effect, site or login", () => {
  const cases = [
    (c) => (c.inputs.extra = { type: "string" }),
    (c) => (c.inputs.sort.enum = ["new", "old", "top"]),
    (c) => (c.inputs.q.type = "number"),
    (c) => (c.effect = "write"),
    (c) => (c.site = "other.com"),
    (c) => (c.requiresLogin = false),
  ];
  for (const change of cases) {
    const after = contract();
    change(after);
    const result = validateRepairContract(contract(), after, {
      outputObligationWeakenedReason: "a reason does not excuse these",
    });
    assert.equal(result.ok, false, change.toString());
  }
});

test("write repair: unverifiable refused, read back first, finish at most once", () => {
  assert.equal(
    writeRepairAction({ effect: "read", verifiable: false, finishAttempts: 0 }),
    "repair_read",
  );
  assert.equal(
    writeRepairAction({ effect: "write", verifiable: false, finishAttempts: 0 }),
    "refuse",
  );
  assert.equal(
    writeRepairAction({ effect: "write", verifiable: true, finishAttempts: 0 }),
    "read_back_first",
  );
  assert.equal(
    writeRepairAction({ effect: "write", verifiable: true, readBack: true, finishAttempts: 0 }),
    "done",
  );
  assert.equal(
    writeRepairAction({ effect: "write", verifiable: true, readBack: false, finishAttempts: 0 }),
    "finish_once",
  );
  assert.equal(
    writeRepairAction({
      effect: "irreversible",
      verifiable: true,
      readBack: false,
      finishAttempts: 1,
    }),
    "refuse",
  );
});
