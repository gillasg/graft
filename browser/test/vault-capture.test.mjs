import assert from "node:assert/strict";
import test from "node:test";
import {
  vaultSubmissionSucceeded,
  vaultVerifySucceeded,
  verifiedAfterLink,
} from "../packages/engine/dist/native-browser-vault.js";

// A fixture signup form: success is the page's own evidence, never a toast. The password field
// is gone after a navigation or an in-page submit; a failed request leaves it in place.
const form = (url, hasPassword) => ({
  url,
  site: "example.com",
  hasPassword,
  password: hasPassword ? "secret" : "",
  username: "me@example.com",
  signup: true,
});

test("success comes from navigation or a removed password field", () => {
  assert.equal(vaultSubmissionSucceeded(form("https://example.com/welcome", false)), true);
  assert.equal(vaultSubmissionSucceeded(form("https://example.com/signup", false)), true);
});

test("a failed signup keeps the password form and is not offered for saving", () => {
  assert.equal(vaultSubmissionSucceeded(form("https://example.com/signup", true)), false);
  assert.equal(vaultSubmissionSucceeded(undefined), false);
});

test("a multi-step sign-up waits for its last step; a code step or a login saves at once", () => {
  const candidate = { signup: true };
  // (a) Step 1 done, step 2 (username, captcha, Create account) still showing: not yet.
  const step2 = { ...form("https://huggingface.co/join", false), signupStep: true };
  assert.equal(vaultSubmissionSucceeded(step2, candidate), false);
  assert.equal(step2.refused, undefined, "an unfinished step is not a refusal, so it stays armed");
  // (b) The last step went through.
  const done = { ...form("https://huggingface.co/welcome", false), signupStep: false };
  assert.equal(vaultSubmissionSucceeded(done, candidate), true);
  // (c) A sign-up that lands on a page with no check left: it saves.
  assert.equal(
    vaultSubmissionSucceeded({ ...form("https://example.com/join/verify", false) }, candidate),
    true,
  );
  // (d) A normal login is never held back by a sign-up step.
  assert.equal(vaultSubmissionSucceeded(step2, { signup: false }), true);
  assert.equal(vaultSubmissionSucceeded({ ...step2, refused: true }, candidate), false);
});

test("Chrome's suggestions open from the empty username, else the password", async () => {
  const { chromeField } = await import("../packages/engine/dist/native-browser-signin-chrome.js");
  const screen = (fields) => ({
    user: false,
    userValue: "",
    password: false,
    code: false,
    ...fields,
  });
  assert.equal(chromeField(screen({ user: true, password: true })), "user");
  assert.equal(chromeField(screen({ user: true, userValue: "me", password: true })), "password");
  assert.equal(chromeField(screen({ password: true })), "password");
  assert.equal(chromeField(screen({ user: true })), "user");
  assert.equal(chromeField(screen({ code: true })), undefined);
});

test("a Chrome fill counts only when the screen's own field filled", async () => {
  const { chromeFilled } = await import("../packages/engine/dist/native-browser-signin-chrome.js");
  const withPassword = { user: true, userValue: "", password: true };
  assert.equal(chromeFilled(withPassword, { ...withPassword, passwordFilled: true }), true);
  assert.equal(chromeFilled(withPassword, { ...withPassword, userValue: "me" }), false);
  const userOnly = { user: true, userValue: "", password: false };
  assert.equal(chromeFilled(userOnly, { ...userOnly, userValue: "me@example.com" }), true);
  assert.equal(chromeFilled(userOnly, userOnly), false);
  assert.equal(chromeFilled(userOnly, undefined), false);
  // A suggestion Chrome only shows is not filled: the page has no value until a real click.
  assert.equal(chromeFilled(withPassword, { ...withPassword, autofill: true }), false);
});

test("Enter on a filled field that submitted the form counts as submitted", async () => {
  const { screenLeft } = await import("../packages/engine/dist/native-browser-signin-chrome.js");
  const before = { url: "http://x/login", user: true, userValue: "", password: true };
  assert.equal(screenLeft(before, { ...before, url: "http://x/home", password: false }), true);
  assert.equal(screenLeft(before, { ...before, password: false }), true);
  assert.equal(screenLeft(before, undefined), true);
  assert.equal(screenLeft(before, before), false);
});

// Batch 3: PyPI saved its login while Fastly's image captcha still showed, and Stack Overflow saved
// on its "Check your email" wall before the account was confirmed.
test("a bot check or an unverified email holds a new login back until it is done", () => {
  const candidate = { signup: true };
  const fastly = { ...form("https://pypi.org/account/register/", false), challenge: true };
  assert.equal(vaultSubmissionSucceeded(fastly, candidate), false);
  assert.equal(vaultSubmissionSucceeded(fastly, { signup: false }), false, "a login too");
  const wall = { ...form("https://stackoverflow.com/users/signup", false), pending: true };
  assert.equal(vaultSubmissionSucceeded(wall, candidate), false);
  assert.equal(vaultSubmissionSucceeded(wall, { signup: false }), true, "a login's 2FA step");
  // After bu.openVerifyLink / bu.fillCode: the page moved on (a log-in form there is fine).
  assert.equal(vaultVerifySucceeded({ ...wall, pending: false }), true);
  assert.equal(vaultVerifySucceeded(form("https://stackoverflow.com/users/login", true)), true);
  assert.equal(vaultVerifySucceeded(wall), false, "still waiting");
  assert.equal(vaultVerifySucceeded({ ...wall, pending: false, challenge: true }), false);
  assert.equal(vaultVerifySucceeded({ ...wall, pending: false, refused: true }), false);
  assert.equal(vaultVerifySucceeded(undefined), false);
});

test("an opened verify link that lands on an error page still finishes the sign-up", () => {
  // Backloggd: the confirm link redirected to an HTTP 406 page Chrome shows as its error page.
  assert.equal(verifiedAfterLink(undefined), true);
  const wall = { ...form("https://backloggd.com/register/confirm-email/", false), pending: true };
  assert.equal(verifiedAfterLink(wall), false, "still on the wall");
  assert.equal(verifiedAfterLink({ ...wall, pending: false, refused: true }), false);
  assert.equal(verifiedAfterLink(form("https://backloggd.com/login/", true)), true);
});
