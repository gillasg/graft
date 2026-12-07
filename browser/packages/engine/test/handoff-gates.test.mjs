import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyHumanGate,
  gateCleared,
  gateNotification,
} from "../dist/native-browser-handoff-gates.js";

test("each human-only gate is recognised from its signals", () => {
  assert.equal(
    classifyHumanGate({ text: "Approve with your phone", hasPasskeyButton: true })?.kind,
    "passkey",
  );
  assert.equal(
    classifyHumanGate({ text: "Enter the code from your phone", hasOneTimeCode: true })?.kind,
    "sms-otp",
  );
  assert.equal(
    classifyHumanGate({ text: "Press and hold to verify you are human" })?.kind,
    "captcha",
  );
  assert.equal(
    classifyHumanGate({ text: "Review and confirm payment", hasPaymentReview: true })?.kind,
    "payment-confirmation",
  );
  assert.equal(classifyHumanGate({ text: "Your basket has 2 items" }), undefined);
});

test("an ordinary code field is not mistaken for a phone-only gate", () => {
  assert.equal(
    classifyHumanGate({ text: "Enter the code we emailed you", hasOneTimeCode: true }),
    undefined,
  );
});

test("a gate notification says what to do, where, and that Graft continues", () => {
  const gate = classifyHumanGate({ hasCaptcha: true });
  const notification = gateNotification(gate, {
    message: "Finish the check on example.com",
    site: "example.com",
    target: { x: 10, y: 20 },
    now: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(notification.title, "Finish the check");
  assert.equal(notification.priority, 2);
  assert.equal(notification.buttons[0].title, "Focus tab");
  assert.equal(notification.contextMessage, "example.com");
  assert.equal(notification.event.kind, "handoff");
  assert.equal(notification.event.gate, "captcha");
  assert.equal(notification.event.autoResume, true);
  assert.deepEqual(notification.event.target, { x: 10, y: 20 });
  assert.equal(notification.event.at, "2026-01-01T00:00:00.000Z");
  assert.match(notification.message, /continues on its own/);
});

test("a new URL clears the gate; otherwise its wording and markup must both go", () => {
  const gate = classifyHumanGate({ text: "Press and hold", hasCaptcha: true });
  const before = { url: "https://example.com/login", text: "Press and hold", hasCaptcha: true };
  assert.equal(gateCleared(gate, before, { url: "https://example.com/home" }), true);
  assert.equal(
    gateCleared(gate, before, { url: before.url, text: "Press and hold", hasCaptcha: true }),
    false,
  );
  // The wording is gone but the captcha widget still marks the page.
  assert.equal(
    gateCleared(gate, before, { url: before.url, text: "Welcome", hasCaptcha: true }),
    false,
  );
  assert.equal(gateCleared(gate, before, { url: before.url, text: "Welcome" }), true);
  assert.equal(gateCleared(gate, before, undefined), false);
});

test("a passkey gate that still shows its button has not cleared", () => {
  const gate = classifyHumanGate({ hasPasskeyButton: true });
  const before = { url: "https://example.com/login", hasPasskeyButton: true };
  assert.equal(
    gateCleared(gate, before, { url: before.url, text: "All done", hasPasskeyButton: true }),
    false,
  );
  assert.equal(gateCleared(gate, before, { url: before.url, text: "All done" }), true);
});
