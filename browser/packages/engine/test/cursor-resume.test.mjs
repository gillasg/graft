// A tab the agent drives that navigates or reloads gets its cursor and pill back as soon as the
// new page is there (the glow paint on commit carries them), at the agent's last point and saying
// what it last said. Once the agent lets go of the tab, a later load there shows nothing of the run.
import assert from "node:assert/strict";
import test from "node:test";

const paints = [];
const scripts = [];
// The engine's default hideAgentCursor reads this key: tests flip it mid-run.
let cursorHidden = false;
globalThis.chrome = {
  runtime: { id: "test", getURL: (path) => "chrome-extension://test/" + path },
  storage: {
    local: { get: async () => ({ "browserkit-hide-agent-cursor": cursorHidden }) },
  },
  tabs: { onRemoved: { addListener: () => undefined } },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
    setTitle: async () => undefined,
  },
  scripting: {
    executeScript: async (options) => {
      scripts.push(options);
      if (options.args?.[0]) paints.push(options.args[0]);
      return [{ result: true }];
    },
  },
};

const cursor = await import("../dist/native-browser-cursor.js");
const session = await import("../dist/native-browser-session.js");
const removalsFor = (tabId) =>
  scripts.filter((options) => options.target?.tabId === tabId && typeof options.func === "function")
    .length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a driven tab remembers the cursor's last point and caption", () => {
  cursor.showAgentCursor({ tabId: 11 }, 410.4, 220.6, true, {
    caption: "Clicking Search",
    transient: true,
  });
  assert.deepEqual(cursor.drivingCursor(11), {
    x: 410,
    y: 221,
    caption: "Clicking Search",
    transient: true,
  });
  cursor.showAgentCaption({ tabId: 11 }, "Opening amazon.in");
  assert.deepEqual(cursor.drivingCursor(11), { x: 410, y: 221, caption: "Opening amazon.in" });
  assert.deepEqual(cursor.resumeUpdate(11), {
    resume: true,
    start: { x: 410, y: 221 },
    caption: "Opening amazon.in",
    soft: true,
  });
});

test("the glow paint on a new page brings the cursor and its pill back at once", async () => {
  cursor.showAgentCursor({ tabId: 12 }, 300, 200);
  await settle();
  paints.length = 0;
  await cursor.showAgentGlow(12);
  await settle();
  const paint = paints.at(-1);
  assert.equal(paint.glowOnly, true);
  assert.equal(paint.resume, true);
  assert.deepEqual(paint.start, { x: 300, y: 200 });
  assert.equal(
    paint.caption,
    "Working",
    "never a lone cursor: a pill with no caption says Working",
  );
});

test("a tab the agent never pointed in, or has let go of, gets only the glow", async () => {
  paints.length = 0;
  await cursor.showAgentGlow(13);
  await settle();
  assert.equal(paints.at(-1).resume, undefined);
  cursor.showAgentCursor({ tabId: 14 }, 100, 100);
  await cursor.removeAgentCursor(14);
  assert.equal(cursor.drivingCursor(14), undefined);
  paints.length = 0;
  await cursor.showAgentGlow(14);
  await settle();
  assert.equal(paints.at(-1)?.resume, undefined);
  // While the user has control the glow dims and no cursor is brought back.
  cursor.showAgentCursor({ tabId: 15 }, 100, 100);
  paints.length = 0;
  await cursor.showAgentGlow(15, true);
  await settle();
  assert.equal(paints.at(-1).resume, undefined);
});

test("a caption-only step paints at the tab's last point, so pill and cursor stay one unit", async () => {
  cursor.showAgentCursor({ tabId: 21 }, 300, 200);
  await settle();
  paints.length = 0;
  cursor.showAgentCaption({ tabId: 21 }, "Reading the page");
  await settle();
  const paint = paints.at(-1);
  assert.equal(paint.caption, "Reading the page");
  assert.equal(paint.x, 300, "the caption carries the point whose cursor it rides beside");
  assert.equal(paint.y, 200);
});

test("a caption-only tab is tracked and a chat sweep removes its pill and cursor", async () => {
  session.bindBrowserSession(22, "chat-a");
  cursor.showAgentCaption({ tabId: 22 }, "Reading the page");
  await settle();
  assert.ok(
    cursor.trackedCursorTabs().includes(22),
    "a tab the agent only captioned is on the terminal-cleanup list",
  );
  const before = removalsFor(22);
  await cursor.clearAgentCursors("chat-a");
  assert.equal(removalsFor(22), before + 1, "the sweep removed the caption-only tab's host");
  assert.equal(cursor.trackedCursorTabs().includes(22), false);
  // The heartbeat reports the same idle chat again: already swept, no second removal script.
  await cursor.clearAgentCursors("chat-a");
  assert.equal(removalsFor(22), before + 1);
});

test("a chat sweep leaves another chat's cursor alone", async () => {
  session.bindBrowserSession(23, "chat-b");
  cursor.showAgentCursor({ tabId: 23 }, 120, 90);
  await settle();
  await cursor.clearAgentCursors("chat-a");
  assert.ok(cursor.trackedCursorTabs().includes(23));
});

test("the end of a run removes the cursor at once, not with the 20 s debugger detach", async (t) => {
  session.bindBrowserSession(24, "chat-c");
  session.beginBrowserRun("chat-c");
  cursor.showAgentCursor({ tabId: 24 }, 140, 110, false, { caption: "Clicking" });
  await settle();
  const before = removalsFor(24);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  session.endBrowserRun("chat-c");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(removalsFor(24), before + 1, "run end itself took the pill and cursor away");
  assert.equal(cursor.trackedCursorTabs().includes(24), false);
  t.mock.timers.reset();
});

test("releasing a chat's sessions sweeps tabs it captioned but never pointed in", async () => {
  session.bindBrowserSession(25, "chat-d");
  cursor.showAgentCaption({ tabId: 25 }, "Opening example.test");
  await settle();
  assert.ok(cursor.trackedCursorTabs().includes(25));
  await session.releaseBrowserSessions("chat-d");
  assert.equal(cursor.trackedCursorTabs().includes(25), false);
});

test("a painted tab no chat owns is swept by any chat's terminal clear", async () => {
  // Shown before any bind (or after ownership let go): no session list names it, so the sweep
  // must take it from the painted list rather than leaving its pill up forever.
  cursor.showAgentCaption({ tabId: 26 }, "Reading the page");
  await settle();
  assert.ok(cursor.trackedCursorTabs().includes(26));
  assert.deepEqual(cursor.trackedCursorTabs("chat-never"), []);
  const before = removalsFor(26);
  await cursor.clearAgentCursors("chat-never");
  assert.equal(removalsFor(26), before + 1, "the orphan's pill goes with the sweep");
  assert.equal(cursor.trackedCursorTabs().includes(26), false);
});

test("a global sweep settles its chats, so the heartbeat's repeat per-chat sweep is a no-op", async () => {
  session.bindBrowserSession(27, "chat-e");
  cursor.showAgentCaption({ tabId: 27 }, "Opening example.test");
  await settle();
  await cursor.clearAgentCursors();
  const before = removalsFor(27);
  await cursor.clearAgentCursors("chat-e");
  assert.equal(removalsFor(27), before, "no second removal script after the global sweep");
});

test("removal takes every host in both roots, stateless ones included, summoned gliding home", async (t) => {
  const { parseHTML } = await import("linkedom");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { document } = parseHTML("<!doctype html><html><head></head><body></body></html>");
  const host = (parent, state) => {
    const el = document.createElement("div");
    Object.defineProperty(el, "__cursorSurface", { value: true });
    if (state) el.__s = state;
    parent.append(el);
    return el;
  };
  // One host per mount root the painter and the remover both have to agree on, plus a host
  // whose painter state never landed and a summoned cursor parked in the shadow mount.
  const htmlHost = host(document.documentElement, { summoned: false });
  const bodyHost = host(document.body, { summoned: false });
  const stateless = host(document.body, undefined);
  const summoned = host(document.documentElement, { summoned: true });
  await cursor.removeAgentCursor(99);
  const remove = scripts.at(-1).func;
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
  if (typeof globalThis.CustomEvent !== "function")
    Object.defineProperty(globalThis, "CustomEvent", {
      value: class CustomEvent {
        constructor(type, init) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
      configurable: true,
    });
  const glided = [];
  globalThis.__cursorBus = { dispatchEvent: (event) => glided.push(event.detail) };
  try {
    remove(false);
  } finally {
    if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
    else delete globalThis.document;
    delete globalThis.__cursorBus;
  }
  t.mock.timers.tick(400);
  assert.equal(stateless.parentNode, null, "a stateless host leaves the page at once");
  assert.equal(htmlHost.parentNode, null, "the documentElement host faded out");
  assert.equal(bodyHost.parentNode, null, "the body host faded out too, not orphaned");
  assert.equal(htmlHost.style.opacity, "0");
  assert.ok(summoned.parentNode, "a summoned cursor is not faded out from under its owner");
  assert.equal(glided.length, 1, "the summoned cursor was sent gliding home exactly once");
  assert.equal(glided[0].release, true);
});

test("turning the cursor off takes an already-painted pill away on the next paint", async () => {
  session.bindBrowserSession(28, "chat-hide");
  cursor.showAgentCursor({ tabId: 28 }, 150, 120, false, { caption: "Working" });
  await settle();
  assert.ok(cursor.trackedCursorTabs("chat-hide").includes(28));
  const before = removalsFor(28);
  cursorHidden = true;
  try {
    // A caption-only step (no pointer) is the next paint: it must remove the pill that is
    // already up, not paint nothing and leave it showing beside a cursor that never paints.
    cursor.showAgentCaption({ tabId: 28 }, "Reading the page");
    await settle();
    assert.equal(removalsFor(28), before + 1, "the hidden caption removed the painted host");
    assert.equal(cursor.trackedCursorTabs("chat-hide").includes(28), false);
    // A pointer step while hidden paints nothing further and removes nothing twice.
    cursor.showAgentCursor({ tabId: 28 }, 160, 130);
    await settle();
    assert.equal(removalsFor(28), before + 1);
  } finally {
    cursorHidden = false;
  }
});
