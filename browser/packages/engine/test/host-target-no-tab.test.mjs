// A fresh session with no working tab still answers host-wide calls (browser.cookies.list for
// `graft cookies export`): they borrow a listed tab instead of failing with NO_TAB.
import assert from "node:assert/strict";
import test from "node:test";
import { browserCodeApi } from "../dist/code-api.js";

function hostTarget(lastTarget, tabs) {
  const start = browserCodeApi.indexOf("async function __hostTarget()");
  const end = browserCodeApi.indexOf("\n}\n", start) + 2;
  const source = browserCodeApi.slice(start, end);
  return new Function("__lastTarget", "browser", `${source}\nreturn __hostTarget();`)(lastTarget, {
    tabs: async () => tabs,
  });
}

test("a fresh session borrows the active listed tab for cookies", async () => {
  const target = await hostTarget(undefined, [
    { target: { tabId: 4 }, active: false },
    { target: { tabId: 7 }, active: true },
  ]);
  assert.deepEqual(target, { tabId: 7 });
});

test("the working tab wins, and a tab another chat holds is skipped", async () => {
  assert.deepEqual(await hostTarget({ tabId: 1 }, []), { tabId: 1 });
  const target = await hostTarget(undefined, [
    { target: { tabId: 2 }, active: true, heldByOther: true },
    { target: { tabId: 3 }, active: false },
  ]);
  assert.deepEqual(target, { tabId: 3 });
});

test("no tab at all still says NO_TAB", async () => {
  await assert.rejects(hostTarget(undefined, []), /NO_TAB/);
});

test("every cookies call awaits the host target", () => {
  assert.doesNotMatch(browserCodeApi, /target: ?__hostTarget\(\)/);
});
