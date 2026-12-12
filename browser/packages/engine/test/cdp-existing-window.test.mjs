// Category 2 item 1: the CDP endpoint's newTab must open inside an existing Chrome window,
// never spawn a new one. spaceWindow() creates a window; the CDP path names an existing one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const windows = [
  { id: 11, focused: false, type: "normal" },
  { id: 12, focused: true, type: "normal" },
  { id: 13, focused: true, type: "popup" },
];
globalThis.chrome = {
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: { get: async () => ({}), set: async () => {} },
  },
  windows: { getAll: async () => windows, get: async () => undefined },
  tabs: { onRemoved: { addListener() {} } },
  runtime: { sendMessage: async () => undefined, onMessage: { addListener() {} } },
  alarms: { create() {}, onAlarm: { addListener() {} } },
};

const { pickExistingWindowId, existingUserWindowId } =
  await import("../dist/native-browser-spaces.js");

test("the focused existing window wins, then any focused normal window, then the first", () => {
  assert.equal(pickExistingWindowId(windows, 11), 11, "the last-focused id beats the list order");
  assert.equal(
    pickExistingWindowId(windows, 99),
    12,
    "a stale focused id falls to the focused window",
  );
  assert.equal(pickExistingWindowId(windows), 12, "popups are not normal windows");
  assert.equal(pickExistingWindowId([{ id: 7, type: "normal" }]), 7);
  assert.equal(pickExistingWindowId([]), undefined, "no window: the caller omits windowId");
  assert.equal(pickExistingWindowId([{ id: 3, type: "popup" }]), undefined);
});

test("existingUserWindowId reads the open windows and creates none", async () => {
  assert.equal(await existingUserWindowId(), 12);
});

test("the CDP newTab path never calls spaceWindow (which creates a window)", () => {
  const source = readFileSync(new URL("../dist/native-browser-cdp.js", import.meta.url), "utf8");
  assert.match(source, /existingUserWindowId\(\)/);
  assert.doesNotMatch(source, /spaceWindow\(chatId\)/);
  assert.doesNotMatch(source, /windows\.create/);
});
