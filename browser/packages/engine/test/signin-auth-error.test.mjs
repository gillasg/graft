// Chess.com 1ecaa5ce: a wrong password reloaded the login page, which showed "This password is
// incorrect." once its script ran; bu.signIn() saw no password field and said signedIn: true. A
// new refusal line after the submit is now SAVED_LOGIN_REJECTED, never signed in.
import assert from "node:assert/strict";
import test from "node:test";

globalThis.chrome ??= {};
const { AUTH_ERROR, newAuthError } = await import("../dist/native-browser-signin-find.js");

test("the lines sites use to refuse a login are read as refusals", () => {
  for (const line of [
    "This password is incorrect. Forgot / Reset password?",
    "Invalid email or password",
    "Wrong password. Try again or click Forgot password to reset it.",
    "Incorrect username or password.",
    "The email and password you entered did not match our records.",
    "Your login credentials are not valid",
    "Email not recognised",
  ])
    assert.match(line, AUTH_ERROR, line);
});

test("hints and unrelated errors are not refusals", () => {
  for (const line of [
    "Password is required",
    "Forgot password?",
    "Something went wrong loading comments",
    "Invalid date",
    "Sign in",
  ])
    assert.doesNotMatch(line, AUTH_ERROR, line);
});

test("only a refusal that is new since the submit counts", () => {
  const stale = "Invalid email or password";
  assert.equal(newAuthError([stale], [stale]), undefined);
  assert.equal(
    newAuthError(["Remember me", "This password is incorrect."], ["Remember me"]),
    "This password is incorrect.",
  );
  assert.equal(newAuthError(["Welcome back!"]), undefined);
});
