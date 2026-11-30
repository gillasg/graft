import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNoProtectedAnswer,
  embedsProtectedAnswer,
  PROTECTED_MARKER,
} from "../dist/protected-marker.js";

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
