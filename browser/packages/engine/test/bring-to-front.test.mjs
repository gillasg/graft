// page.bringToFront() shows the tab to the person: it unfolds the collapsed agent tab group the
// tab sits in, makes the tab active and focuses its window. It used to resolve without doing it.
import assert from "node:assert/strict";
import test from "node:test";

globalThis.chrome = { runtime: { id: "test" } };

const { bringTabToFront } = await import("../dist/code-tab-front.js");
const { browserPlaywrightApi } = await import("../dist/code-api-playwright.js");
const { backgroundModeFromStored, mayBringToFront } =
  await import("../dist/native-browser-focus.js");

function fakeChrome({ groupId = 7, collapsed = true, missing = false } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      tabs: {
        get: async (id) => (missing ? undefined : { id, windowId: 3, groupId }),
        update: async (id, change) => calls.push(["tab", id, change]),
      },
      tabGroups: {
        get: async (id) => ({ id, collapsed }),
        update: async (id, change) => calls.push(["group", id, change]),
      },
      windows: { update: async (id, change) => calls.push(["window", id, change]) },
    },
  };
}

test("bringToFront unfolds the collapsed group, activates the tab and focuses its window", async () => {
  const { api, calls } = fakeChrome();
  const result = await bringTabToFront({ tabs: "front", target: { tabId: 42 } }, api);
  assert.deepEqual(result, { tabId: 42, windowId: 3, active: true, expanded: true });
  assert.deepEqual(calls, [
    ["group", 7, { collapsed: false }],
    ["tab", 42, { active: true }],
    ["window", 3, { focused: true }],
  ]);
});

test("bringToFront leaves an open group and an ungrouped tab alone", async () => {
  const open = fakeChrome({ collapsed: false });
  await bringTabToFront({ target: { tabId: 1 } }, open.api);
  assert.deepEqual(
    open.calls.map(([kind]) => kind),
    ["tab", "window"],
  );
  const loose = fakeChrome({ groupId: -1 });
  const result = await bringTabToFront({ tabId: 2 }, loose.api);
  assert.equal(result.expanded, false);
  assert.deepEqual(
    loose.calls.map(([kind]) => kind),
    ["tab", "window"],
  );
});

test("bringToFront names a bad or closed tab clearly", async () => {
  await assert.rejects(bringTabToFront({ target: {} }, fakeChrome().api), /INVALID_TARGET/);
  await assert.rejects(
    bringTabToFront({ target: { tabId: 9 } }, fakeChrome({ missing: true }).api),
    /TARGET_LOST/,
  );
});

test("background mode holds a normal run's bringToFront back without touching the tab", async () => {
  const { api, calls } = fakeChrome();
  const result = await bringTabToFront({ target: { tabId: 42 } }, api, {
    backgroundMode: true,
    agentInFront: false,
  });
  assert.deepEqual(result, {
    tabId: 42,
    windowId: 3,
    active: false,
    expanded: false,
    heldInBackground: true,
  });
  assert.deepEqual(calls, []);
});

test("Work in front and an explicit foreground need still bring the tab forward", async () => {
  const inFront = fakeChrome();
  await bringTabToFront({ target: { tabId: 1 } }, inFront.api, {
    backgroundMode: true,
    agentInFront: true,
  });
  assert.deepEqual(
    inFront.calls.map(([kind]) => kind),
    ["group", "tab", "window"],
  );
  const explicit = fakeChrome();
  await bringTabToFront({ target: { tabId: 1 } }, explicit.api, {
    backgroundMode: true,
    agentInFront: false,
    explicitForeground: true,
  });
  assert.deepEqual(
    explicit.calls.map(([kind]) => kind),
    ["group", "tab", "window"],
  );
});

test("the focus policy is default-on and only an explicit off turns it off", () => {
  assert.equal(backgroundModeFromStored(undefined), true);
  assert.equal(backgroundModeFromStored(true), true);
  assert.equal(backgroundModeFromStored(false), false);
  assert.equal(backgroundModeFromStored("off"), false);
  assert.equal(mayBringToFront({ backgroundMode: true, agentInFront: false }), false);
  assert.equal(mayBringToFront({ backgroundMode: true, agentInFront: true }), true);
  assert.equal(mayBringToFront({ backgroundMode: false, agentInFront: false }), true);
});

test("page.bringToFront goes through the browser instead of resolving as a no-op", () => {
  assert.doesNotMatch(browserPlaywrightApi, /bringToFront: async \(\) => undefined/);
  assert.match(browserPlaywrightApi, /bringToFront: \(\) => __call\(\{tabs:'front', target\}\)/);
});
