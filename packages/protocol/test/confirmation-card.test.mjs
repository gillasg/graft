import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConfirmationCard,
  confirmationPayloadSummary,
  requiresConfirmation,
  runWithConfirmation,
} from "../dist/index.js";

// The irreversible-action confirmation card gate: fail-closed, masked, and absent for
// reversible actions.

const irreversible = { action: "placeOrder", target: "example.com", effect: "irreversible" };

test("classification: explicit effect wins, destructive names are irreversible, reads stay reads", () => {
  assert.equal(requiresConfirmation(irreversible), true);
  assert.equal(requiresConfirmation({ action: "updateNote", effect: "write" }), false);
  assert.equal(requiresConfirmation({ action: "searchProducts", effect: "read" }), false);
  assert.equal(requiresConfirmation({ action: "deleteAccount" }), true);
  assert.equal(requiresConfirmation({ action: "sendMessage" }), true);
  assert.equal(requiresConfirmation({ action: "getCancelledOrders" }), false);
});

test("a reversible action gets no card and runs at once", async () => {
  let asked = 0;
  let ran = 0;
  const result = await runWithConfirmation(
    { action: "updateNote", effect: "write", payload: { text: "hi" } },
    async () => {
      asked += 1;
      return { confirm: true };
    },
    async () => {
      ran += 1;
      return "done";
    },
  );
  assert.equal(result, "done");
  assert.equal(ran, 1);
  assert.equal(asked, 0, "no prompt fatigue: a reversible write is never carded");
});

test("irreversible without a confirm does not execute", async () => {
  let ran = 0;
  await assert.rejects(
    runWithConfirmation(
      irreversible,
      async () => ({ confirm: false }),
      async () => {
        ran += 1;
      },
    ),
    /USER_CANCELLED: .* was cancelled; nothing was run/,
  );
  assert.equal(ran, 0);
});

test("irreversible with a confirm executes exactly once", async () => {
  let ran = 0;
  let seen;
  const result = await runWithConfirmation(
    { ...irreversible, payload: { q: "lamp" } },
    async (card) => {
      seen = card;
      return { confirm: true };
    },
    async () => {
      ran += 1;
      return "ordered";
    },
  );
  assert.equal(result, "ordered");
  assert.equal(ran, 1);
  assert.equal(seen.kind, "confirm-card");
  assert.equal(seen.confirmLabel, "Confirm");
  assert.equal(seen.cancelLabel, "Cancel");
  assert.equal(seen.defaultAction, "cancel");
  assert.equal(seen.target, "example.com");
  assert.match(seen.message, /placeOrder is irreversible/);
  assert.match(seen.message, /Payload: \{"q":"lamp"\}/);
});

test("timeout defaults to Cancel and does not execute", async () => {
  let ran = 0;
  await assert.rejects(
    runWithConfirmation(
      irreversible,
      () => new Promise(() => {}),
      async () => {
        ran += 1;
      },
      { timeoutMs: 20 },
    ),
    /USER_CANCELLED: .* timed out after 20 ms with no answer, so it defaulted to Cancel; nothing was run/,
  );
  assert.equal(ran, 0);
});

test("an ask channel that fails is fail-closed too", async () => {
  let ran = 0;
  await assert.rejects(
    runWithConfirmation(
      irreversible,
      async () => {
        throw new Error("cancelled");
      },
      async () => {
        ran += 1;
      },
    ),
    /USER_CANCELLED: .* could not be answered \(cancelled\); nothing was run/,
  );
  assert.equal(ran, 0);
});

test("secret-shaped payload strings are masked on the card; ordinary words pass through", () => {
  const secrets = [
    "hf_abcdefghijklmnopqrstuvwxyz",
    "sk-abcdefghijklmnopqrstuvwxyz",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "github_pat_abcdefghijklmnopqrstuvwxyz0123456789",
    "xai-abcdefghijklmnopqrstuvwxyz",
  ];
  const card = buildConfirmationCard({
    ...irreversible,
    payload: { note: secrets.join(" "), password: "hunter22", project: "sk-learn guide" },
  });
  for (const secret of secrets) assert.ok(!card.message.includes(secret), `leaked ${secret}`);
  assert.ok(!card.message.includes("hunter22"), "secret-named keys lose their values");
  assert.match(card.payloadSummary, /\[redacted\]/);
  assert.match(card.payloadSummary, /<redacted>/);
  assert.ok(card.payloadSummary.includes("sk-learn guide"), "precision words are not mangled");
  assert.equal(confirmationPayloadSummary(undefined), "(no payload)");
});

test("a prohibited payload is never confirmable-away: no card, no execution", async () => {
  let asked = 0;
  let ran = 0;
  await assert.rejects(
    runWithConfirmation(
      { ...irreversible, payload: { handle: "graft-sealed:abcdef123456" } },
      async () => {
        asked += 1;
        return { confirm: true };
      },
      async () => {
        ran += 1;
      },
    ),
    /CONFIRMATION_PROHIBITED: .* was not run and cannot be confirmed away/,
  );
  assert.equal(asked, 0);
  assert.equal(ran, 0);
});
