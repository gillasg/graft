// A Google sign-in popup used to close the executor socket (4001 "Inventory sync required") over
// and over: an over-long popup URL failed the tab schema, and a tab read in a window that was
// already closing was refused by the daemon. Either way the whole socket was torn down under a
// running browser cell. Now the tab text is clamped, a tab in a vanished window is skipped, and a
// refused change is repaired by a fresh full snapshot on the same socket.
import assert from "node:assert/strict";
import test from "node:test";

const listeners = {};
const event = (name) => ({
  addListener: (fn) => ((listeners[name] ??= []).push(fn), undefined),
});
const fire = (name, ...args) => (listeners[name] ?? []).forEach((fn) => fn(...args));
const store = {};
const windows = new Map([[1, { id: 1, focused: true, state: "normal", type: "normal" }]]);
const tabs = new Map([[10, tab(10, 1, "https://example.test/")]]);

function tab(id, windowId, url) {
  return {
    id,
    windowId,
    index: 0,
    url,
    title: "t",
    status: "complete",
    active: true,
    pinned: false,
  };
}

globalThis.WebSocket ??= { OPEN: 1 };
globalThis.chrome = {
  storage: {
    session: {
      get: async (key) => ({ [key]: store[key] }),
      set: async (value) => void Object.assign(store, value),
    },
  },
  tabs: {
    query: async () => [...tabs.values()],
    get: async (id) => {
      if (!tabs.has(id)) throw new Error("No tab");
      return tabs.get(id);
    },
    onCreated: event("tabCreated"),
    onUpdated: event("tabUpdated"),
    onMoved: event("x"),
    onAttached: event("x"),
    onActivated: event("x"),
    onRemoved: event("tabRemoved"),
    onReplaced: event("x"),
  },
  windows: {
    getAll: async () => [...windows.values()],
    get: async (id) => {
      if (!windows.has(id)) throw new Error("No window");
      return windows.get(id);
    },
    onCreated: event("x"),
    onRemoved: event("x"),
    onFocusChanged: event("x"),
  },
};

const { synchronizeBrowserInventory, toInventoryTab, clampText, currentInventoryTabs } =
  await import("../dist/native-inventory-client.js");

/** A daemon stand-in: applies fulls, refuses the first delta it is told to, never closes. */
function fakeDaemon() {
  const handlers = { message: new Set(), close: new Set() };
  const sent = [];
  const state = { refuseNext: false, closed: undefined, windows: new Set() };
  const socket = {
    readyState: 1,
    addEventListener: (type, fn) => handlers[type]?.add(fn),
    removeEventListener: (type, fn) => handlers[type]?.delete(fn),
    close: (code, reason) => (state.closed = { code, reason }),
    send(raw) {
      const message = JSON.parse(raw);
      sent.push(message);
      const reply = (value) =>
        queueMicrotask(() => handlers.message.forEach((fn) => fn({ data: JSON.stringify(value) })));
      if (message.kind === "browser.inventory.full") {
        state.windows = new Set(message.windows.map((w) => w.windowId));
        return reply({
          kind: "browser.inventory.applied",
          generation: message.generation,
          lastSequence: 0,
        });
      }
      const unknownWindow =
        message.delta.kind === "tab.upsert" && !state.windows.has(message.delta.tab.windowId);
      if (state.refuseNext || unknownWindow) {
        state.refuseNext = false;
        return reply({
          kind: "browser.inventory.resync",
          generation: message.generation,
          expectedSequence: 1,
        });
      }
      if (message.delta.kind === "window.upsert") state.windows.add(message.delta.window.windowId);
      reply({
        kind: "browser.inventory.applied",
        generation: message.generation,
        lastSequence: message.sequence,
      });
    },
  };
  return { socket, sent, state };
}

const identity = {
  clientInstanceId: "11111111-1111-4111-8111-111111111111",
  browserRunId: "22222222-2222-4222-8222-222222222222",
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a sign-in popup tab with a very long URL and title still fits the inventory", () => {
  const long = `https://accounts.google.com/o/oauth2/auth?state=${"x".repeat(9000)}`;
  const parsed = toInventoryTab({ ...tab(20, 1, long), title: "y".repeat(2000) }, identity, {
    tabIncarnation: "33333333-3333-4333-8333-333333333333",
    documentEpoch: 0,
  });
  assert.equal(parsed.url.length, 8192);
  assert.equal(parsed.title.length, 1024);
  assert.equal(clampText("short", 10), "short");
});

test("popup open/close churn never closes the executor socket", async () => {
  const daemon = fakeDaemon();
  await synchronizeBrowserInventory(daemon.socket, identity);

  // A popup opens with an over-long OAuth URL and updates while loading.
  windows.set(2, { id: 2, focused: true, state: "normal", type: "popup" });
  tabs.set(20, tab(20, 2, `https://accounts.google.com/signin?state=${"s".repeat(9000)}`));
  fire("tabCreated", tabs.get(20));
  fire("tabUpdated", 20, { status: "loading" });
  await settle();
  assert.ok(currentInventoryTabs().some((t) => t.target.tabId === 20));

  // It closes between the tab read and the window read: the tab is skipped, not refused.
  windows.delete(2);
  fire("tabUpdated", 20, { status: "complete" });
  await settle();

  // A refused change (a late ack, a sequence gap) is repaired by a full snapshot in place.
  const fulls = daemon.sent.filter((m) => m.kind === "browser.inventory.full").length;
  daemon.state.refuseNext = true;
  tabs.set(10, { ...tabs.get(10), title: "changed" });
  fire("tabUpdated", 10, {});
  await settle();
  assert.equal(daemon.sent.filter((m) => m.kind === "browser.inventory.full").length, fulls + 1);

  // The repaired session keeps sending deltas on the next generation.
  tabs.set(10, { ...tabs.get(10), title: "again" });
  fire("tabUpdated", 10, {});
  await settle();
  const last = daemon.sent.at(-1);
  assert.equal(last.kind, "browser.inventory.delta");
  assert.equal(last.sequence, 1);
  assert.equal(daemon.state.closed, undefined, "the socket was never closed");
});
