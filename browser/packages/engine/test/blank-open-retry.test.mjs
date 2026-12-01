// A new tab whose first load never left about:blank is navigated again and waited for, so an
// immediate read lands on the real page instead of failing with TARGET_LOST.
import assert from "node:assert/strict";
import test from "node:test";

let state = { url: "about:blank", status: "complete" };
const updates = [];
globalThis.chrome = {
  tabs: {
    update: async (tabId, props) => {
      updates.push([tabId, props.url]);
      state = { url: "about:blank", status: "loading" };
      setTimeout(() => (state = { url: props.url, status: "complete" }), 30);
      return { id: tabId };
    },
    get: async () => state,
  },
};

const { retryBlankOpen, stuckOnBlank, loadedAway } =
  await import("../dist/native-browser-blank-open.js");

const blank = "still showing about:blank; retry with a longer timeout";

test("only a load that never left about:blank is retried", () => {
  assert.equal(stuckOnBlank(blank), true);
  assert.equal(stuckOnBlank("net::ERR_NAME_NOT_RESOLVED"), false);
  assert.equal(stuckOnBlank(undefined), false);
  assert.equal(loadedAway({ url: "about:blank", status: "complete" }), false);
  assert.equal(loadedAway({ url: "https://a.test/", status: "loading" }), false);
  assert.equal(loadedAway({ url: "https://a.test/", status: "complete" }), true);
});

test("a blank open is sent again and waits for the real page", async () => {
  const reason = await retryBlankOpen(7, "https://github.com/x/releases", blank, 2000);
  assert.equal(reason, undefined);
  assert.deepEqual(updates, [[7, "https://github.com/x/releases"]]);
});

test("other failures pass through untouched, and a page that never loads stays failed", async () => {
  updates.length = 0;
  assert.equal(await retryBlankOpen(7, "https://a.test/", "net::ERR_FAILED"), "net::ERR_FAILED");
  assert.equal(updates.length, 0);
  globalThis.chrome.tabs.update = async (tabId) => ({ id: tabId });
  state = { url: "about:blank", status: "complete" };
  assert.equal(await retryBlankOpen(7, "https://a.test/", blank, 300), blank);
});
