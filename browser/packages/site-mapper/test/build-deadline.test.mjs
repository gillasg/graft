// One `site_mapper build` drives a site in a background tab with its own model. On the macOS soak
// it outlived the chat that asked for it (318 s of silence until the chat's 360 s timeout) and its
// tab stayed open. A build now has its own end-to-end budget, stops on the caller's abort, and
// always closes its recording tab.
import assert from "node:assert/strict";
import test from "node:test";
import { buildAbility } from "../dist/index.js";
import { startFixtureSite } from "./fixture-site.mjs";
import { tempHome } from "./helpers.mjs";
import { FakeBrowser } from "./fake-browser.mjs";

/** A model that keeps asking for one browser step: it never finishes on its own. */
function endlessModel(delayMs = 0) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    complete: async () => {
      calls += 1;
      if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
      return {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: `call-${calls}`,
            name: "browser_code",
            arguments: { code: "return 1" },
          },
        ],
      };
    },
  };
}

test("a build stops at its own budget and closes its recording tab", async (t) => {
  await tempHome(t);
  const site = await startFixtureSite();
  t.after(() => site.close());
  const previous = process.env.SITE_MAPPER_BUILD_DEADLINE_MS;
  process.env.SITE_MAPPER_BUILD_DEADLINE_MS = "250";
  t.after(() => {
    if (previous === undefined) delete process.env.SITE_MAPPER_BUILD_DEADLINE_MS;
    else process.env.SITE_MAPPER_BUILD_DEADLINE_MS = previous;
  });
  const browser = new FakeBrowser();
  const model = endlessModel(30);
  const started = Date.now();
  const result = await buildAbility(site.origin, "list two products", {
    model,
    bridge: async () => browser,
    maxSteps: 1000,
  });
  const tookMs = Date.now() - started;
  assert.ok(tookMs < 4000, `the build returned in ${tookMs} ms, not after a chat timeout`);
  assert.equal(result.saved, undefined, "a stopped build saves nothing");
  assert.match(String(result.stopped?.why ?? ""), /budget/);
  assert.deepEqual(browser.closed, [1], "the recording tab was closed");
});

test("a build stops when the caller aborts it, and closes its tab", async (t) => {
  await tempHome(t);
  const site = await startFixtureSite();
  t.after(() => site.close());
  const controller = new AbortController();
  const browser = new FakeBrowser();
  const model = endlessModel(20);
  setTimeout(() => controller.abort(new Error("the chat was stopped")), 120);
  const result = await buildAbility(site.origin, "list two products", {
    model,
    bridge: async () => browser,
    maxSteps: 1000,
    signal: controller.signal,
  });
  assert.equal(result.saved, undefined);
  assert.match(String(result.stopped?.why ?? ""), /stopped/i);
  assert.deepEqual(browser.closed, [1]);
});

test("an already-aborted caller never opens a tab", async (t) => {
  await tempHome(t);
  const site = await startFixtureSite();
  t.after(() => site.close());
  const controller = new AbortController();
  controller.abort();
  const browser = new FakeBrowser();
  const model = endlessModel();
  const result = await buildAbility(site.origin, "list two products", {
    model,
    bridge: async () => browser,
    signal: controller.signal,
  });
  assert.equal(result.saved, undefined);
  assert.equal(browser.tabs.length, 0, "no recording tab was opened");
});
