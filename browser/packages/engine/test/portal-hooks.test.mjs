// The three observation points are opt-in, typed and contained: a listener that throws never
// breaks a navigation, a fetch or a challenge probe.
import assert from "node:assert/strict";
import test from "node:test";
import { PortalHooks, portalHooks } from "../dist/portal-hooks.js";

test("before-navigate, network-response and challenge listeners each get their event", () => {
  const hooks = new PortalHooks();
  const seen = [];
  const stopNav = hooks.onBeforeNavigate((event) => seen.push(["nav", event.url]));
  hooks.onNetworkResponse((event) => seen.push(["net", event.status]));
  hooks.onChallengeDetected((event) => seen.push(["check", event.block.code, event.source]));
  assert.equal(hooks.active(), true);
  assert.equal(hooks.listenerCount("onBeforeNavigate"), 1);
  hooks.emitBeforeNavigate({ tabId: 7, url: "https://example.test/" });
  hooks.emitNetworkResponse({ tabId: 7, url: "https://example.test/api", status: 200 });
  hooks.emitChallengeDetected({
    tabId: 7,
    vendors: ["f5"],
    block: { code: "WAF_CHALLENGE", reason: "wall", retryable: false },
    source: "fetch",
  });
  assert.deepEqual(seen, [
    ["nav", "https://example.test/"],
    ["net", 200],
    ["check", "WAF_CHALLENGE", "fetch"],
  ]);
  stopNav();
  hooks.emitBeforeNavigate({ tabId: 7, url: "https://example.test/two" });
  assert.equal(seen.length, 3);
});

test("use() subscribes all three and one call removes them", () => {
  const hooks = new PortalHooks();
  let count = 0;
  const stop = hooks.use({
    onBeforeNavigate: () => count++,
    onNetworkResponse: () => count++,
    onChallengeDetected: () => count++,
  });
  hooks.emitBeforeNavigate({ tabId: 1, url: "https://a.test/" });
  hooks.emitNetworkResponse({ url: "https://a.test/", status: 200 });
  hooks.emitChallengeDetected({ vendors: [], source: "page" });
  assert.equal(count, 3);
  stop();
  assert.equal(hooks.active(), false);
});

test("a throwing listener is contained and the next listener still runs", () => {
  const hooks = new PortalHooks();
  let ran = false;
  const warnings = [];
  const original = console.warn;
  console.warn = (line) => warnings.push(String(line));
  try {
    hooks.onBeforeNavigate(() => {
      throw new Error("listener bug");
    });
    hooks.onBeforeNavigate(() => {
      ran = true;
    });
    hooks.emitBeforeNavigate({ tabId: 2, url: "https://b.test/" });
  } finally {
    console.warn = original;
  }
  assert.equal(ran, true);
  assert.match(warnings[0], /onBeforeNavigate listener failed: listener bug/);
});

test("the engine hub starts empty after a reset", () => {
  portalHooks.reset();
  assert.equal(portalHooks.active(), false);
  let seen = 0;
  const stop = portalHooks.onNetworkResponse(() => seen++);
  portalHooks.emitNetworkResponse({ status: 204, url: "https://c.test/" });
  assert.equal(seen, 1);
  stop();
  portalHooks.reset();
});
