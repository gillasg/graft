import test from "node:test";
import assert from "node:assert/strict";
import { parseDraftPreview } from "../dist/draft-preview.js";

const block = JSON.stringify({
  kind: "gmail-draft",
  app: "Gmail",
  recipient: "ana@example.com",
  subject: "Table for two",
  body: "Hi Ana,\n\nEight tonight still works?",
  action: "Send",
  fields: [{ label: "When", value: "8:00 pm" }],
});

test("a preview block becomes a card and the words stay readable", () => {
  const parsed = parseDraftPreview(`Send this email?\n\n<graft-preview>${block}</graft-preview>`);
  assert.equal(parsed.text, "Send this email?");
  assert.equal(parsed.preview?.kind, "gmail-draft");
  assert.equal(parsed.preview?.recipient, "ana@example.com");
  assert.equal(parsed.preview?.fields?.[0].label, "When");
});

test("plain text, a malformed block or an unknown kind is left as text", () => {
  assert.deepEqual(parseDraftPreview("Just a question"), { text: "Just a question" });
  assert.equal(
    parseDraftPreview('<graft-preview>{"nope":true}</graft-preview>').preview,
    undefined,
  );
  assert.equal(parseDraftPreview("<graft-preview>{bad json}</graft-preview>").preview, undefined);
  assert.equal(
    parseDraftPreview('<graft-preview>{"kind":"other"}</graft-preview>').preview,
    undefined,
  );
});
