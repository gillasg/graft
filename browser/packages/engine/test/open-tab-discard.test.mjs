// openTab that fails after creating its tab (TARGET_LOST on about:blank) closes and forgets that
// tab, so it never lingers as a blank tab browser.tabs() cannot see.
import assert from "node:assert/strict";
import test from "node:test";

const replaced = [];
globalThis.chrome = { tabs: { onReplaced: { addListener: (fn) => replaced.push(fn) } } };
const { discardOnFailure } = await import("../dist/native-browser-open-discard.js");
const { clearReplacements } = await import("../dist/native-browser-tab-replaced.js");

function deps() {
  const removed = [];
  const forgotten = [];
  return {
    removed,
    forgotten,
    remove: async (id) => {
      removed.push(id);
      if (id === 404) throw new Error("No tab with id: 404");
    },
    forget: (id) => forgotten.push(id),
  };
}

test("a failed open closes and forgets the blank tab it created", async () => {
  clearReplacements();
  const d = deps();
  await assert.rejects(
    discardOnFailure(
      7,
      async () => {
        throw new Error("TARGET_LOST");
      },
      d,
    ),
    /TARGET_LOST/,
  );
  assert.deepEqual(d.removed, [7]);
  assert.deepEqual(d.forgotten, [7]);
});

test("a swapped tab is closed under both ids; an already-closed tab is not an error", async () => {
  clearReplacements();
  replaced.forEach((fn) => fn(8, 404));
  const d = deps();
  await assert.rejects(
    discardOnFailure(404, async () => Promise.reject(new Error("RUN_RESET")), d),
    /RUN_RESET/,
  );
  assert.deepEqual(d.removed.sort(), [404, 8].sort());
});

test("a successful open keeps its tab", async () => {
  const d = deps();
  assert.equal(await discardOnFailure(9, async () => "ok", d), "ok");
  assert.deepEqual(d.removed, []);
});
