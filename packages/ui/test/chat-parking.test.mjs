import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
globalThis.window = new globalThis.EventTarget();

const { parkedChat, parkedChats, parkChat, unparkChat } = await import("../dist/chat-parking.js");

test("a parked chat keeps its title and last request until it is resumed", () => {
  store.clear();
  parkChat("chat-1", "Book a table", "Book a table for two at 8");
  assert.equal(parkedChat("chat-1")?.prompt, "Book a table for two at 8");
  assert.equal(parkedChat("chat-1")?.title, "Book a table");
  unparkChat("chat-1");
  assert.equal(parkedChat("chat-1"), undefined);
});

test("stored JSON that is not a park list never crashes a page", () => {
  store.clear();
  store.set("graftParkedChats", "{not json");
  assert.deepEqual(parkedChats(), {});
  store.set("graftParkedChats", JSON.stringify({ x: { title: "t", prompt: "p" } }));
  assert.equal(parkedChats().x.prompt, "p");
});

test("parking dispatches one event so every Graft surface repaints", () => {
  store.clear();
  let fired = 0;
  const listener = () => fired++;
  globalThis.window.addEventListener("graft.chats.parked", listener);
  parkChat("chat-2", "Later", "Do it later");
  globalThis.window.removeEventListener("graft.chats.parked", listener);
  assert.equal(fired, 1);
  unparkChat("chat-2");
});
