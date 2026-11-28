// A tab the agent drives that navigates or reloads gets its cursor and pill back as soon as the
// new page is there (the glow paint on commit carries them), at the agent's last point and saying
// what it last said. Once the agent lets go of the tab, a later load there shows nothing of the run.
import assert from "node:assert/strict";
import test from "node:test";

const paints = [];
globalThis.chrome = {
  runtime: { id: "test", getURL: (path) => "chrome-extension://test/" + path },
  storage: { local: { get: async () => ({}) } },
  tabs: { onRemoved: { addListener: () => undefined } },
  action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
  scripting: {
    executeScript: async (options) => {
      if (options.args?.[0]) paints.push(options.args[0]);
      return [{ result: true }];
    },
  },
};

const cursor = await import("../dist/native-browser-cursor.js");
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
