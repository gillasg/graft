// Batch 2, npm re-login: Sign In stayed disabled for a moment after the password went in, the
// click was swallowed and bu.signIn() said SUBMIT_NO_EFFECT. The submit now waits for the button.
import assert from "node:assert/strict";
import test from "node:test";

const { clickSubmit } = await import("../dist/native-browser-signin-page.js");

test("a disabled submit button is retried until it turns on", async () => {
  const answers = ["disabled", "disabled", true];
  const seen = [];
  const clicked = await clickSubmit(
    7,
    async (tabId, code) => {
      seen.push(code.includes('"disabled"'));
      return answers.shift();
    },
    2000,
  );
  assert.equal(clicked, true);
  assert.equal(seen.length, 3);
});

test("a button that stays disabled falls back (no click counted)", async () => {
  assert.equal(await clickSubmit(7, async () => "disabled", 300), false);
  assert.equal(await clickSubmit(7, async () => false, 300), false);
});
