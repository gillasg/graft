// A tab the agent opened is owned: closing it closes it. A tab the user already had is borrowed:
// closing it only lets go. Every close is explained once, so the model can say why a tab went away.
import assert from "node:assert/strict";
import test from "node:test";

const tabs = new Map();
const removed = [];
const detached = [];
globalThis.chrome = {
  storage: {
    local: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
  },
  debugger: { detach: async ({ tabId }) => detached.push(tabId) },
  tabs: {
    get: async (id) => tabs.get(id),
    remove: async (id) => {
      removed.push(id);
      tabs.delete(id);
    },
    ungroup: async () => undefined,
  },
  runtime: { onStartup: { addListener() {} } },
  alarms: { create() {}, onAlarm: { addListener() {} } },
  windows: { getLastFocused: async () => undefined },
  tabGroups: { TAB_GROUP_ID_NONE: -1 },
};

const { trackAgentTab, borrowAgentTab, closeChatTab } =
  await import("../dist/native-browser-tab-cleanup.js");
const {
  closedTabsNote,
  isOwnedTab,
  noteClosedTab,
  resetTabOwnership,
  tabOwnership,
  takeClosedTabs,
} = await import("../dist/native-browser-tab-ownership.js");

test("an opened tab is owned and a borrowed one is not", async () => {
  resetTabOwnership();
  tabs.set(1, { id: 1, groupId: -1, url: "https://example.test/" });
  tabs.set(2, { id: 2, groupId: -1, url: "https://user.test/" });
  trackAgentTab(1, "chat-a");
  borrowAgentTab(2);
  assert.equal(tabOwnership(1), "owned");
  assert.equal(tabOwnership(2), "borrowed");
  assert.equal(isOwnedTab(1), true);
  assert.equal(isOwnedTab(2), false);
  assert.equal(isOwnedTab(3), false, "an unknown tab belongs to the user");
  void closeChatTab;
});

test("closing a borrowed tab detaches and leaves the user's tab open", async () => {
  resetTabOwnership();
  removed.length = 0;
  detached.length = 0;
  tabs.clear();
  tabs.set(2, { id: 2, groupId: -1, url: "https://user.test/" });
  borrowAgentTab(2);
  const result = await closeChatTab("chat-a", 2);
  assert.equal(result.closed, 0);
  assert.equal(result.detached, true);
  assert.match(result.note, /user's \(borrowed\)/);
  assert.equal(tabs.has(2), true);
  assert.deepEqual(removed, []);
  assert.deepEqual(detached, [2]);
});

test("closing an owned tab closes it and explains why", async () => {
  resetTabOwnership();
  removed.length = 0;
  tabs.clear();
  tabs.set(4, { id: 4, groupId: -1, url: "https://shop.test/cart" });
  trackAgentTab(4, "chat-b");
  const result = await closeChatTab("chat-b", 4);
  assert.deepEqual(result, { closed: 4 });
  assert.equal(tabs.has(4), false);
  const notes = takeClosedTabs("chat-b");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].reason, "closed by browser.closeTab");
  assert.equal(notes[0].url, "https://shop.test/cart");
});

test("the closed_tabs note names each tab and points at keepTab()", () => {
  resetTabOwnership();
  noteClosedTab(7, "closed after sitting idle", "https://example.test/a");
  const note = closedTabsNote("chat-c", 0);
  assert.match(
    note,
    /closed_tabs: tab 7 \(https:\/\/example\.test\/a\): closed after sitting idle/,
  );
  assert.match(note, /page\.keep\(\) \(keepTab\(\)\)/);
  assert.equal(closedTabsNote("chat-c", 0), "", "a close is explained exactly once");
});

test("notes before a cell started are not repeated in it", () => {
  resetTabOwnership();
  noteClosedTab(8, "closed at the end of the run");
  assert.deepEqual(takeClosedTabs("chat-d", Date.now() + 1000), []);
});
