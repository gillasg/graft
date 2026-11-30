// Batch 4: what an agent is told when a target is covered by a nameless layer, or its tab is gone.
import assert from "node:assert/strict";
import test from "node:test";

globalThis.chrome ??= {};
globalThis.chrome.tabs ??= { get: async () => undefined };
const { blankCover } = await import("../dist/native-browser-input-ready.js");
const { stepFailure } = await import("../dist/code-step-errors.js");

test("a nameless backdrop is recognised as one, a named dialog is not", () => {
  assert.ok(blankCover("covered by an unnamed invisible div layer (a backdrop or loading screen)"));
  assert.ok(!blankCover('covered by dialog "Cookies"; act inside it'));
});

// Discogs: told to "attach a live one", the agent called browser.attach(), which does not exist.
test("a lost tab names browser.tabs, browser.attachTab and browser.openTab", async () => {
  const step = { op: "click", target: { tabId: 7 }, element: { kind: "ref", ref: "1" } };
  const failed = await stepFailure(
    step,
    new Error("TARGET_LOST: Detached while handling command."),
  );
  const text = String(failed instanceof Error ? failed.message : failed);
  assert.match(text, /browser\.tabs\(\)/);
  assert.match(text, /browser\.attachTab\(id\)/);
  assert.match(text, /browser\.openTab\(url\)/);
  assert.doesNotMatch(text, /attach a live one/);
});
