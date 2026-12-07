// A ref whose node was replaced is found again in the live DOM by its signature before it is
// called stale. The walk is bounded, so a huge page cannot turn a miss into a long stall.
import assert from "node:assert/strict";
import test from "node:test";

const calls = [];
let found = true;
globalThis.chrome = {
  debugger: {
    sendCommand: async (_source, method, params = {}) => {
      calls.push({ method, params });
      if (method === "Runtime.evaluate") {
        return found
          ? { result: { objectId: "node-1", subtype: "node" } }
          : { result: { type: "object", subtype: "null", value: null } };
      }
      if (method === "DOM.describeNode") return { node: { backendNodeId: 77 } };
      return {};
    },
    onEvent: { addListener() {} },
    onDetach: { addListener() {} },
  },
  tabs: { get: async () => ({}), onRemoved: { addListener() {} } },
  runtime: { onInstalled: { addListener() {} }, id: "x" },
};

const { DEREF_WALKER_BUDGET, recoverRefNode } =
  await import("../dist/native-browser-ref-recovery.js");

test("the walker looks at no more than 5,000 nodes", () => {
  assert.equal(DEREF_WALKER_BUDGET, 5000);
});

test("a moved node is recovered by its role, name and position", async () => {
  calls.length = 0;
  found = true;
  const ref = {
    backendNodeId: 5,
    role: "button",
    name: "Save changes",
    signature: "button::Save changes::0",
    documentEpoch: 2,
  };
  const recovered = await recoverRefNode({ tabId: 3 }, ref);
  assert.deepEqual(recovered, { backendNodeId: 77, role: "button", name: "Save changes" });
  const evaluated = calls.find((call) => call.method === "Runtime.evaluate");
  assert.match(evaluated.params.expression, /"budget":5000/);
  assert.match(evaluated.params.expression, /"role":"button"/);
});

test("a node that is really gone recovers nothing", async () => {
  found = false;
  const recovered = await recoverRefNode(
    { tabId: 3 },
    { backendNodeId: 5, role: "link", name: "Next", signature: "link::Next::1" },
  );
  assert.equal(recovered, undefined);
});
