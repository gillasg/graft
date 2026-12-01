import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import {
  ANY_FIELD,
  clearProtectedAnswers,
  protectTypedAnswer,
  protectedStore,
  resolveFillValue,
} from "../dist/handoff-protected.js";
import { createWriteFence } from "../dist/write-fence.js";
import { browserWriteFenceApi } from "../dist/code-api-write-fence.js";
import { guardedSignIn } from "../dist/second-sign-in.js";
import { withChallengeMethod } from "../dist/native-browser-signin-method.js";

const SECRET = "482913";
const page = "https://bank.example/verify";

test("a sign-in hand-off's typed answer reaches agent code only as a handle", () => {
  clearProtectedAnswers();
  const shown = protectTypedAnswer(SECRET, { kind: "auth" }, { url: page });
  assert.match(shown, /^graft-protected:/);
  assert.equal(shown.includes(SECRET), false);
  assert.equal(inspect({ shown }).includes(SECRET), false);
  assert.equal(protectedStore().pending, 1);
});

test("a plain hand-off answer stays plain text", () => {
  assert.equal(protectTypedAnswer("blue", {}, { url: page }), "blue");
  assert.equal(protectTypedAnswer("blue", { kind: "captcha" }, { url: page }), "blue");
});

test("the fill path releases a protected answer once, on its own origin", () => {
  clearProtectedAnswers();
  const handle = protectTypedAnswer(SECRET, { kind: "auth" }, { url: page });
  assert.equal(resolveFillValue("plain", { url: page, field: "x" }), "plain");
  assert.equal(
    resolveFillValue(handle, { url: "https://bank.example/other", field: "#otp" }),
    SECRET,
  );
  assert.throws(() => resolveFillValue(handle, { url: page, field: "#otp" }), /already used/);
});

test("a protected answer is refused on another origin or another field", () => {
  clearProtectedAnswers();
  const offOrigin = protectTypedAnswer(SECRET, { kind: "auth" }, { url: page });
  assert.throws(
    () => resolveFillValue(offOrigin, { url: "https://evil.example/", field: "#otp" }),
    /changed origin/,
  );
  const bound = protectTypedAnswer(SECRET, { kind: "auth" }, { url: page, field: "#otp" });
  assert.throws(() => resolveFillValue(bound, { url: page, field: "#search" }), /focused field/);
  const again = protectTypedAnswer(SECRET, { kind: "auth" }, { url: page, field: "#otp" });
  assert.equal(resolveFillValue(again, { url: page, field: "#otp" }), SECRET);
  assert.notEqual(ANY_FIELD, "#otp");
  clearProtectedAnswers();
  assert.equal(protectedStore().pending, 0);
});

test("a second sign-in is refused between a commit and its read-back", async () => {
  const fence = createWriteFence();
  await guardedSignIn(fence, () => true);
  fence.enteringCommit("place-order");
  assert.deepEqual(fence.awaitingReadBack(), ["place-order"]);
  await assert.rejects(
    guardedSignIn(fence, () => true),
    /SecondSignInRefused|between commit/,
  );
  fence.verified();
  await guardedSignIn(fence, () => true);
  await assert.rejects(
    guardedSignIn(fence, () => false),
    /session was not kept/,
  );
});

test("the cell API's ensureSignedIn uses the same fence", async () => {
  const api = new Function(
    `${browserWriteFenceApi}; return { enteringCommit, readBackDone, ensureSignedIn };`,
  )();
  await api.ensureSignedIn(async () => true);
  api.enteringCommit("send");
  await assert.rejects(
    api.ensureSignedIn(async () => true),
    /SecondSignInRefused/,
  );
  api.readBackDone();
  await api.ensureSignedIn(async () => true);
  await assert.rejects(
    api.ensureSignedIn(async () => false),
    /SessionNotKept/,
  );
  await assert.rejects(
    api.ensureSignedIn(async () => {
      throw new Error("boom");
    }),
    /SessionNotKept: the session was not kept: boom/,
  );
});

test("a sign-in that needs a code names the method picked on this site before", async () => {
  const saved = new Map();
  const ask = async (request) => {
    if (request.credential === "save-challenge-method") {
      saved.set(request.url, request.method);
      return { saved: true };
    }
    if (request.credential === "challenge-method")
      return { method: saved.get(request.url) ?? null };
    return undefined;
  };
  const needs = { signedIn: false, site: "bank.example", reason: "NEEDS_CODE" };
  assert.equal((await withChallengeMethod(needs, ask, page)).challengeMethod, undefined);
  const picked = await withChallengeMethod(needs, ask, page, "email");
  assert.equal(picked.challengeMethod, "email");
  assert.equal(saved.get(page), "email");
  assert.equal((await withChallengeMethod(needs, ask, page)).challengeMethod, "email");
  const done = await withChallengeMethod({ signedIn: true, site: "bank.example" }, ask, page);
  assert.equal(done.challengeMethod, undefined);
  await withChallengeMethod(needs, ask, page, "carrier-pigeon");
  assert.equal(saved.get(page), "email");
});
