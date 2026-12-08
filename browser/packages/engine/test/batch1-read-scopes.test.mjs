// A second read of the same scope is a diff; the first is the full tree. A scoped read is marked
// so its refs stay apart from the full tree's, and full: true always asks for the whole page.
import assert from "node:assert/strict";
import test from "node:test";
import {
  isScopedRead,
  isSubtreeRead,
  readScopeKey,
  shouldDiffOnReread,
} from "../dist/observe/read-scopes.js";

test("a scope's key names exactly what the read covered", () => {
  assert.equal(readScopeKey(undefined), "full");
  assert.equal(readScopeKey({}), "full");
  assert.equal(readScopeKey({ selector: "#cart" }), "selector=#cart");
  assert.equal(readScopeKey({ root: "f1:e2" }), "root=f1:e2");
  assert.equal(readScopeKey({ interactive: true }), "interactive");
  assert.equal(readScopeKey({ query: "price" }), "query=price");
  assert.equal(
    readScopeKey({ selector: "#cart", interactive: true }),
    "selector=#cart|interactive",
  );
});

test("a scoped read is anything that covers part of the page", () => {
  assert.equal(isScopedRead(undefined), false);
  assert.equal(isScopedRead({}), false);
  for (const step of [{ selector: "#a" }, { root: "e3" }, { interactive: true }, { query: "save" }])
    assert.equal(isScopedRead(step), true, JSON.stringify(step));
  assert.equal(isSubtreeRead({ root: "e3" }), true);
  assert.equal(isSubtreeRead({ selector: "main" }), false);
});

test("a reread of a seen scope diffs; the first read is full and full: true escapes", () => {
  const seen = new Set(["full"]);
  assert.equal(shouldDiffOnReread(undefined, seen), true);
  assert.equal(shouldDiffOnReread({ full: true }, seen), false);
  assert.equal(shouldDiffOnReread({ selector: "#cart" }, new Set(["selector=#cart"])), true);
  assert.equal(shouldDiffOnReread({ selector: "#cart" }, new Set(["full"])), false);
});
