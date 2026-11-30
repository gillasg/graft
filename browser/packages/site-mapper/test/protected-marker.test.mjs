import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNoProtectedAnswer,
  embedsProtectedAnswer,
  PROTECTED_MARKER,
} from "../dist/protected-marker.js";
import { lintPublicAbility, publishErrors } from "../dist/ability-publish.js";

function ability(code) {
  const now = new Date().toISOString();
  return {
    name: "sign in",
    site: "example.com",
    description: "Sign in",
    kind: "read",
    inputs: { type: "object", properties: {} },
    ways: [{ kind: "script", runtime: "node", code }],
    tests: [],
    options: {},
    stats: { runs: 0, failures: 0 },
    createdBy: "agent",
    createdAt: now,
    updatedAt: now,
  };
}

test("a handle marker or secret template is detected", () => {
  assert.equal(embedsProtectedAnswer(`fill(${PROTECTED_MARKER}abc)`), true);
  assert.equal(embedsProtectedAnswer("type('{{ secret.otp }}')"), true);
  assert.equal(embedsProtectedAnswer("return { title: 'tea' }"), false);
});

test("saving a source that embeds a protected answer is refused", () => {
  assert.throws(
    () => assertNoProtectedAnswer("login", [{ code: "type('{{secret.password}}')" }]),
    /PROTECTED_ANSWER/,
  );
  assert.doesNotThrow(() => assertNoProtectedAnswer("login", [{ code: "return 1" }]));
});

test("publishing an ability that embeds a handle is an error", () => {
  const errors = publishErrors(lintPublicAbility(ability(`type("${PROTECTED_MARKER}x1")`)));
  assert.ok(errors.some((finding) => finding.code === "protected_answer"));
});
