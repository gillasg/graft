// A navigation Chrome refused keeps the network's code: a SOCKS, proxy or certificate failure is
// NETWORK with its own hint (never CHROME_ERROR "Chrome refused the step"), whether it arrives as
// a webNavigation event or as the errorText a CDP navigate answer carries instead of throwing.
import assert from "node:assert/strict";
import test from "node:test";
import { describeError } from "@browserkit/protocol";

function event() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    fire: (...args) => [...listeners].forEach((fn) => fn(...args)),
  };
}
const nav = {
  onCommitted: event(),
  onDOMContentLoaded: event(),
  onErrorOccurred: event(),
  onHistoryStateUpdated: event(),
  onReferenceFragmentUpdated: event(),
};
let navigateResult = {};
globalThis.chrome = {
  debugger: {
    sendCommand: async (_debuggee, method) => (method === "Page.navigate" ? navigateResult : {}),
    onEvent: event(),
    onDetach: event(),
  },
  tabs: {
    get: async () => ({ url: "https://old.example/" }),
    update: async () => ({}),
    onRemoved: event(),
    onUpdated: event(),
  },
  webNavigation: nav,
  runtime: { onInstalled: event(), onStartup: event(), id: "x" },
  storage: { local: { get: async () => ({}), set: async () => {} } },
};

const { navigateReady } = await import("../dist/native-browser-navigation.js");
const { navigationError, navigateResultError } =
  await import("../dist/native-browser-load-result.js");
const { errorCode } = await import("../dist/native-browser-common.js");

test("a SOCKS/proxy/tunnel failure is PROXY_ERROR with its own hint, never CHROME_ERROR", () => {
  const cases = [
    ["net::ERR_SOCKS_CONNECTION_FAILED", /proxy between this browser and the site failed/],
    ["net::ERR_PROXY_CONNECTION_FAILED", /proxy between this browser and the site failed/],
    ["net::ERR_TUNNEL_CONNECTION_FAILED", /proxy between this browser and the site failed/],
  ];
  for (const [chromeError, hint] of cases) {
    const error = navigationError(chromeError, "https://site.test/");
    assert.equal(error.message, "PROXY_ERROR", chromeError);
    assert.equal(error.detail, "navigation failed: " + chromeError, chromeError);
    const text = describeError("PROXY_ERROR", error.detail);
    assert.match(text, hint, chromeError);
    assert.doesNotMatch(text, /Chrome refused/, chromeError);
    assert.equal(errorCode(new Error(error.detail)), "PROXY_ERROR", chromeError);
  }
  // Certificates and connection failures stay NETWORK.
  for (const [chromeError, hint] of [
    ["net::ERR_CERT_AUTHORITY_INVALID", /security certificate was refused/],
    ["net::ERR_SSL_PROTOCOL_ERROR", /security certificate was refused/],
    ["net::ERR_NAME_NOT_RESOLVED", /site could not be reached/],
  ]) {
    const error = navigationError(chromeError, "https://site.test/");
    assert.equal(error.message, "NETWORK", chromeError);
    const text = describeError("NETWORK", error.detail);
    assert.match(text, hint, chromeError);
    assert.doesNotMatch(text, /Chrome refused/, chromeError);
    assert.equal(errorCode(new Error(error.detail)), "NETWORK", chromeError);
  }
  // A superseded navigation is not a failure; a policy block keeps its own code.
  assert.equal(navigationError("net::ERR_ABORTED", "https://site.test/"), undefined);
  assert.equal(navigationError("", "https://site.test/"), undefined);
  assert.equal(
    navigationError("net::ERR_BLOCKED_BY_CLIENT", "https://site.test/").message,
    "POLICY_BLOCKED",
  );
});

test("a CDP navigate answer with errorText fails at once instead of waiting out the timeout", async () => {
  navigateResult = { errorText: "net::ERR_SOCKS_CONNECTION_FAILED" };
  const started = Date.now();
  await assert.rejects(
    navigateReady(7, "https://site.test/", 30_000, "https://ref.test/"),
    (error) => {
      assert.equal(error.message, "PROXY_ERROR");
      assert.match(error.detail, /ERR_SOCKS_CONNECTION_FAILED/);
      return true;
    },
  );
  assert.ok(Date.now() - started < 100, "must not wait out the navigate timeout");
  assert.equal(
    navigateResultError({ errorText: "net::ERR_ABORTED" }, "https://site.test/"),
    undefined,
  );
  assert.equal(navigateResultError({}, "https://site.test/"), undefined);
});
