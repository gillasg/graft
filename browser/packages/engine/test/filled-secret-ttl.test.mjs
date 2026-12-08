import assert from "node:assert/strict";
import test from "node:test";
import {
  CODE_TTL_MS,
  hideCards,
  hideSecrets,
  PASSWORD_TTL_MS,
  rememberSecrets,
  setSecretClock,
} from "../dist/native-browser-secrets.js";

test("spaced, dashed and bare card numbers are removed; ids are not", () => {
  assert.equal(hideCards("card 4111 1111 1111 1111 ok"), "card [card removed] ok");
  assert.equal(hideCards("card 4111-1111-1111-1111"), "card [card removed]");
  assert.equal(hideCards("pan 5555555555554444"), "pan [card removed]");
  assert.equal(hideCards("amex 3782 822463 10005"), "amex [card removed]");
  // Fails the checksum: left alone.
  assert.equal(hideCards("order 4111 1111 1111 1112"), "order 4111 1111 1111 1112");
  // A 19-digit post id, even one that passes the checksum, is not a card.
  assert.equal(hideCards("post 2001234567890123459"), "post 2001234567890123459");
});

test("filled one-time codes expire after minutes, passwords after hours", () => {
  let now = 1_000_000;
  setSecretClock(() => now);
  rememberSecrets(["482913", "hunter2-pass"]);
  assert.equal(hideSecrets("code 482913 pw hunter2-pass"), "code [removed] pw [removed]");
  now += CODE_TTL_MS + 1;
  assert.equal(hideSecrets("code 482913 pw hunter2-pass"), "code 482913 pw [removed]");
  now += PASSWORD_TTL_MS;
  assert.equal(hideSecrets("pw hunter2-pass"), "pw hunter2-pass");
  setSecretClock(Date.now);
});
