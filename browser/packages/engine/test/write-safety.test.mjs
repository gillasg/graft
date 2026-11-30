import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyWriteResponse,
  stepWriteNote,
  summarizeStateChanging,
  writeNote,
} from "../dist/write-requests.js";
import { createWriteFence } from "../dist/write-fence.js";
import { browserWriteFenceApi } from "../dist/code-api-write-fence.js";

const at = 1000;
const req = (method, url, extra = {}) => ({
  method,
  url,
  type: "Fetch",
  startedAt: at,
  done: true,
  ...extra,
});

test("groups state-changing requests by method, origin and path", () => {
  const summary = summarizeStateChanging(
    [
      req("GET", "https://shop.test/api/cart"),
      req("POST", "https://shop.test/api/cart?x=1", { status: 200 }),
      req("POST", "https://shop.test/api/cart?x=2", { status: 500 }),
      req("DELETE", "https://shop.test/api/item/4", { done: false }),
      req("POST", "https://www.google-analytics.com/collect"),
      req("POST", "https://shop.test/old", { startedAt: 10 }),
      req("POST", "https://shop.test/checkout", { type: "Document", status: 302 }),
      req("PUT", "https://shop.test/me", { initiator: { type: "other" }, status: 204 }),
    ],
    { since: at },
  );
  assert.equal(summary.telemetry, 1);
  assert.deepEqual(summary.requests[0], {
    method: "POST",
    origin: "https://shop.test",
    path: "/api/cart",
    resourceType: "Fetch",
    count: 2,
    statuses: [200, 500],
    unanswered: 0,
    initiator: "page",
  });
  assert.equal(summary.requests[1].unanswered, 1);
  assert.equal(summary.requests[2].initiator, "form");
  assert.equal(summary.requests[3].initiator, "ours");
  assert.equal(summary.requests.length, 4);
});

test("caps the list and counts the rest", () => {
  const many = Array.from({ length: 25 }, (_, i) =>
    req("POST", `https://a.test/p${i}`, { status: 200 }),
  );
  const summary = summarizeStateChanging(many, { since: 0 });
  assert.equal(summary.requests.length, 20);
  assert.equal(summary.omitted, 5);
});

test("classifyWriteResponse reads the site's answer", () => {
  assert.equal(classifyWriteResponse({ status: 200, body: '{"ok":true}' }), "confirmed");
  assert.equal(classifyWriteResponse({ status: 302 }), "confirmed");
  assert.equal(
    classifyWriteResponse({ status: 200, body: { data: null, errors: [{ message: "x" }] } }),
    "failed",
  );
  assert.equal(classifyWriteResponse({ status: 202 }), "queued");
  assert.equal(classifyWriteResponse({ status: 200, body: { status: "queued" } }), "queued");
  assert.equal(classifyWriteResponse({ status: 422 }), "failed");
  assert.equal(classifyWriteResponse({}), "unknown");
});

test("step note lists writes and incidents only when the step may have written", () => {
  assert.equal(writeNote({ requests: [] }), "");
  const recorders = new Map([
    [1, { entries: new Map([["a", req("POST", "https://a.test/x", { status: 201 })]]) }],
  ]);
  const note = stepWriteNote([1, 2], 0, (tab) => recorders.get(tab));
  assert.match(note, /stateChangingRequests: POST https:\/\/a\.test\/x \[201\]/);
  assert.match(note, /hostIncidents: capture_unavailable \(tab 2\).*read the site back/);
  assert.equal(
    stepWriteNote([2], 0, () => undefined),
    "",
  );
});

test("an entered commit mark is never sent again, whatever the step is called", () => {
  const fence = createWriteFence(() => 5);
  fence.enteringCommit("place-order", { step: "checkout.js" });
  assert.throws(() => fence.enteringCommit("place-order", { step: "checkout-copy.js" }), {
    name: "CommitAlreadySent",
    message: /read the site back/,
  });
  assert.deepEqual(
    fence.fencedCommits().map((m) => m.name),
    ["place-order"],
  );
});

test("a lost result settles the mark too", () => {
  const fence = createWriteFence();
  fence.streamLost("save-address");
  assert.throws(() => fence.enteringCommit("save-address"), { name: "CommitAlreadySent" });
});

test("only proof nothing was created reopens a mark", () => {
  const fence = createWriteFence();
  fence.enteringCommit("pay");
  for (const siteRefused of [
    { status: 500, refusedWhole: true },
    { timedOut: true },
    { status: 409, refusedWhole: true },
    { status: 400, duplicate: true, formErrors: true },
    { status: 200 },
  ])
    assert.equal(fence.notCommitted("pay", { siteRefused }), false);
  assert.throws(() => fence.enteringCommit("pay"));
  assert.equal(fence.notCommitted("pay", { siteRefused: { status: 422, formErrors: true } }), true);
  assert.doesNotThrow(() => fence.enteringCommit("pay"));
  assert.equal(
    fence.notCommitted("unknown", { siteRefused: { status: 400, refusedWhole: true } }),
    false,
  );
});

test("a failure after a commit or a write means verify first", () => {
  const fence = createWriteFence();
  assert.deepEqual(fence.stepFailed({}), { verifyFirst: false });
  assert.deepEqual(fence.stepFailed({ sentWrites: 1 }), { verifyFirst: true });
  assert.equal(fence.verifyFirst(), true);
  fence.verified();
  assert.deepEqual(fence.stepFailed({ enteredCommit: true }), { verifyFirst: true });
});

test("the cell API embeds the same fence", () => {
  const api = new Function(
    `${browserWriteFenceApi}; return { enteringCommit, notCommitted, fencedCommits };`,
  )();
  api.enteringCommit("submit");
  assert.throws(() => api.enteringCommit("submit"), /CommitAlreadySent/);
  assert.equal(api.fencedCommits().length, 1);
});
