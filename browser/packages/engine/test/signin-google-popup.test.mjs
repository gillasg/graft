import assert from "node:assert/strict";
import test from "node:test";

function stub() {
  const cache = new Map();
  return new Proxy(function () {}, {
    get: (_, key) => {
      if (key === "then") return undefined;
      if (!cache.has(key)) cache.set(key, stub());
      return cache.get(key);
    },
    apply: () => Promise.resolve(undefined),
  });
}
globalThis.chrome = stub();

const { googleSignIn, SCAN_GOOGLE } = await import("../dist/native-browser-signin-google.js");
const { markerEvidence, newMarkers } = await import("../dist/native-browser-signin-marker.js");
const { passwordlessMethodOf, siteOfUrl } =
  await import("../dist/native-browser-signin-passwordless.js");

const sleep = async () => {};

function deps(overrides) {
  const clicks = [];
  const closed = [];
  return {
    clicks,
    closed,
    deps: {
      findButton: async () => ({ x: 1, y: 1 }),
      clickSite: async () => clicks.push("site"),
      googleTab: async () => undefined,
      scanGoogle: async () => ({ kind: "other" }),
      clickGoogle: async () => clicks.push("continue"),
      settled: async () => true,
      fedcmAccount: () => undefined,
      closeTab: async (id) => closed.push(id),
      sleep,
      timeoutMs: 300,
      ...overrides,
    },
  };
}

test("a GIS popup's 'signing back in' Continue is clicked again when the first click did not take", async () => {
  let polls = 0;
  const run = deps({
    // The popup stays on Continue for a while, then closes once the click lands.
    googleTab: async () => (polls++ < 9 ? 91 : undefined),
    scanGoogle: async () => ({ kind: "consent", x: 4, y: 4 }),
    timeoutMs: 5_000,
  });
  const result = await googleSignIn(run.deps, "agent@gmail.com");
  assert.equal(result.signedIn, true);
  assert.ok(run.clicks.filter((click) => click === "continue").length >= 2, "Continue retried");
  assert.deepEqual(run.closed, [], "nothing left to close after success");
});

test("a Google popup left open by a failed sign-in is closed", async () => {
  const run = deps({
    googleTab: async () => 91,
    scanGoogle: async () => ({ kind: "other" }),
  });
  const result = await googleSignIn(run.deps, undefined);
  assert.equal(result.reason, "GOOGLE_NO_EFFECT");
  assert.deepEqual(run.closed, [91]);
});

test("a marker the signed-out page already had never proves a Google sign-in", async () => {
  const run = deps({ markers: async () => ["account:account"] });
  const result = await googleSignIn(run.deps, undefined);
  assert.equal(result.signedIn, false);
  const signed = deps({
    markers: (() => {
      let calls = 0;
      return async () => (calls++ === 0 ? ["account:account"] : ["account:account", "signout"]);
    })(),
  });
  assert.equal((await googleSignIn(signed.deps, undefined)).signedIn, true);
});

test("signed-in markers: only new ones count", () => {
  assert.deepEqual(newMarkers(["avatar"], ["avatar", "signout"]), ["signout"]);
  assert.equal(markerEvidence(["avatar"], ["avatar"]), "only-old-markers");
  assert.equal(markerEvidence([], []), "no-markers");
  assert.equal(markerEvidence([], ["signout"]), "new-marker");
});

test("Google's 'Continue as <name>' button counts as Continue", () => {
  assert.match(SCAN_GOOGLE, /continue as/);
});

test("a finished email code or link names its passwordless method", () => {
  assert.equal(passwordlessMethodOf({ filled: true }), "email-otp");
  assert.equal(passwordlessMethodOf({ opened: true }), "magic-link");
  assert.equal(passwordlessMethodOf({ filled: false, reason: "NO_CODE" }), undefined);
  assert.equal(siteOfUrl("https://www.makemytrip.com/login"), "makemytrip.com");
});

test("a Continue click that throws TARGET_LOST is retried instead of ending the sign-in", async () => {
  let polls = 0;
  let attempts = 0;
  const run = deps({
    googleTab: async () => (polls++ < 9 ? 91 : undefined),
    scanGoogle: async () => ({ kind: "consent", x: 4, y: 4 }),
    clickGoogle: async () => {
      attempts++;
      if (attempts === 1) throw new Error("TARGET_LOST");
    },
    timeoutMs: 5_000,
  });
  const result = await googleSignIn(run.deps, undefined);
  assert.equal(result.signedIn, true);
  assert.ok(attempts >= 2, "Continue clicked again after the lost click");
});

test("the same Google account listed twice is one account, picked without asking", async () => {
  let polls = 0;
  const picked = [];
  const run = deps({
    googleTab: async () => (polls++ < 2 ? 91 : undefined),
    scanGoogle: async () => ({
      kind: "chooser",
      accounts: [
        { email: "agent@gmail.com", x: 1, y: 1 },
        { email: "Agent@gmail.com", x: 1, y: 9 },
      ],
    }),
    clickGoogle: async (_tab, point) => picked.push(point.email),
  });
  const result = await googleSignIn(run.deps, undefined);
  assert.notEqual(result.reason, "CHOOSE_ACCOUNT");
  assert.equal(result.signedIn, true);
  assert.deepEqual(picked, ["agent@gmail.com"]);
});
