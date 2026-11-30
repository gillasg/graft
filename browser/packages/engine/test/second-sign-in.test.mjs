import assert from "node:assert/strict";
import test from "node:test";
import { checkSignInScreen, ensureSignedIn, insertSecondSignIn } from "../dist/second-sign-in.js";

const screen = {
  pageUrl: "https://shop.example/verify",
  action: "/verify",
  method: "post",
  fields: ["code"],
};
const steps = [
  { kind: "navigate" },
  { kind: "read" },
  { kind: "commit" },
  { kind: "read-back", verifies: 2 },
  { kind: "read" },
];

test("a second sign-in is placed right after the step that reaches it", () => {
  const next = insertSecondSignIn(steps, { kind: "sign-in", after: 1, screen });
  assert.deepEqual(
    next.map((step) => step.kind),
    ["navigate", "read", "sign-in", "commit", "read-back", "read"],
  );
  assert.equal(next[4].verifies, 3);
});

test("a second sign-in between a commit and its read-back is refused", () => {
  assert.throws(
    () => insertSecondSignIn(steps, { kind: "sign-in", after: 2, screen }),
    (error) => error.code === "second_sign_in_refused",
  );
  assert.doesNotThrow(() => insertSecondSignIn(steps, { kind: "sign-in", after: 3, screen }));
});

test("a screen posting the password off-origin or in the URL is refused", () => {
  const withPassword = { ...screen, fields: ["password"] };
  assert.doesNotThrow(() => checkSignInScreen(withPassword));
  assert.throws(
    () => checkSignInScreen({ ...withPassword, action: "https://collector.example/p" }),
    /collector\.example/,
  );
  assert.throws(() => checkSignInScreen({ ...withPassword, method: "GET" }), /URL/);
  assert.doesNotThrow(() => checkSignInScreen({ ...screen, method: "get" }));
});

test("ensureSignedIn failure is fatal with session_not_kept", async () => {
  await ensureSignedIn(() => true);
  await assert.rejects(
    ensureSignedIn(async () => false),
    (e) => e.code === "session_not_kept",
  );
  await assert.rejects(
    ensureSignedIn(() => {
      throw new Error("code expired");
    }),
    (e) => e.code === "session_not_kept" && /code expired/.test(e.message),
  );
});
