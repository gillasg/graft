// Refs survive a framework remount: a read keys each id on the node's role, name and position,
// so the node React mounted in place of another inherits the exact ref the agent already holds.
import assert from "node:assert/strict";
import test from "node:test";
import {
  parseRefSignature,
  recycleRefs,
  refSignature,
  SignatureIndex,
} from "../dist/observe/ref-signatures.js";

test("a signature is role, the first 100 name characters and the nth lookalike", () => {
  assert.equal(refSignature("button", "  Save\n changes ", 0), "button::Save changes::0");
  assert.equal(refSignature("button", "x".repeat(200), 2), `button::${"x".repeat(100)}::2`);
  assert.deepEqual(parseRefSignature(refSignature("link", "Next", 3)), {
    role: "link",
    name: "Next",
    nth: 3,
  });
  assert.equal(parseRefSignature("not a signature"), undefined);
});

test("a remounted control keeps its old ref and the replacement is recorded", () => {
  const first = recycleRefs([
    { backendNodeId: 10, role: "button", name: "Save", fallbackRef: "e0" },
    { backendNodeId: 11, role: "button", name: "Cancel", fallbackRef: "e1" },
  ]);
  assert.deepEqual(first.refs, ["e0", "e1"]);
  assert.equal(first.replacements.size, 0);

  // React unmounts Save and mounts a new node for it; Cancel is untouched.
  const second = recycleRefs(
    [
      { backendNodeId: 11, role: "button", name: "Cancel", fallbackRef: "e0" },
      { backendNodeId: 21, role: "button", name: "Save", fallbackRef: "e1" },
    ],
    {
      signatures: first.signatures,
      refs: new Map([
        ["e0", { ref: "e0", backendNodeId: 10 }],
        ["e1", { ref: "e1", backendNodeId: 11 }],
      ]),
    },
  );
  assert.deepEqual(second.refs, ["e1", "e0"]);
  assert.equal(second.replacements.get("e0")?.previousBackendNodeId, 10);
  assert.equal(second.replacements.get("e0")?.backendNodeId, 21);
  assert.equal(second.replacements.has("e1"), false);
});

test("lookalikes stay distinct through their nth position", () => {
  const first = recycleRefs([
    { backendNodeId: 1, role: "button", name: "Edit", fallbackRef: "e0" },
    { backendNodeId: 2, role: "button", name: "Edit", fallbackRef: "e1" },
    { backendNodeId: 3, role: "button", name: "Edit", fallbackRef: "e2" },
  ]);
  // The same three rows, one re-rendered in place: their ids stay 1, 2 and 3's.
  const second = recycleRefs(
    [
      { backendNodeId: 1, role: "button", name: "Edit", fallbackRef: "e0" },
      { backendNodeId: 9, role: "button", name: "Edit", fallbackRef: "e1" },
      { backendNodeId: 3, role: "button", name: "Edit", fallbackRef: "e2" },
    ],
    {
      signatures: first.signatures,
      refs: new Map([
        ["e0", { ref: "e0", backendNodeId: 1 }],
        ["e1", { ref: "e1", backendNodeId: 2 }],
        ["e2", { ref: "e2", backendNodeId: 3 }],
      ]),
    },
  );
  assert.deepEqual(second.refs, ["e0", "e1", "e2"]);
  assert.equal(second.replacements.get("e1")?.previousBackendNodeId, 2);
  assert.equal(second.replacements.has("e0"), false);
});

test("a name seen for the first time keeps its positional ref", () => {
  const first = recycleRefs([{ backendNodeId: 1, role: "button", name: "A", fallbackRef: "e0" }]);
  const second = recycleRefs(
    [
      { backendNodeId: 1, role: "button", name: "A", fallbackRef: "e0" },
      { backendNodeId: 2, role: "button", name: "B", fallbackRef: "e1" },
    ],
    { signatures: first.signatures },
  );
  assert.deepEqual(second.refs, ["e0", "e1"]);
  assert.equal(second.signatures.get("button::A::0"), "e0");
  assert.equal(second.signatures.get("button::B::0"), "e1");
});

test("the signature index is bounded, least recently used first", () => {
  const index = new SignatureIndex(2);
  index.set("a", new Map([["button::A::0", "e0"]]));
  index.set("b", new Map([["button::B::0", "e0"]]));
  // Reading a keeps it warm, so b is the one evicted by c.
  assert.ok(index.get("a"));
  index.set("c", new Map([["button::C::0", "e0"]]));
  assert.equal(index.size, 2);
  assert.ok(index.get("a"));
  assert.equal(index.get("b"), undefined);
  assert.ok(index.get("c"));
  index.deletePrefix("a|");
  index.delete("a");
  assert.equal(index.get("a"), undefined);
});

// Live dialog: "Cancel" kept its old ref f1:e17 from the last snapshot, while "Select image" was
// now 17th in the frame and took f1:e17 positionally. Every ref in one snapshot must be unique.
test("a recycled ref never collides with another element's positional ref", () => {
  const first = recycleRefs([
    { backendNodeId: 1, role: "f1:button", name: "Cancel", fallbackRef: "f1:e17" },
  ]);
  const second = recycleRefs(
    [
      { backendNodeId: 2, role: "f1:button", name: "Select image", fallbackRef: "f1:e17" },
      { backendNodeId: 1, role: "f1:button", name: "Cancel", fallbackRef: "f1:e18" },
      { backendNodeId: 3, role: "f1:button", name: "Upload", fallbackRef: "f1:e19" },
    ],
    {
      signatures: first.signatures,
      refs: new Map([["f1:e17", { ref: "f1:e17", backendNodeId: 1 }]]),
    },
  );
  assert.equal(second.refs[1], "f1:e17", "Cancel keeps its ref");
  assert.equal(new Set(second.refs).size, second.refs.length, second.refs.join(", "));
  assert.deepEqual(second.refs, ["f1:e18", "f1:e17", "f1:e19"]);
});
