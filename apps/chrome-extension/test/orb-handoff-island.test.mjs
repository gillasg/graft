// While Graft waits on the user, the engine's hand-off card is the one surface on the page: the
// cursor box's "Working · 210s" pill used to show beside it. The overlay watches for the card's
// marker, steps aside while it is up and comes straight back on I'm done or Skip.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

async function load() {
  const directory = await mkdtemp(fileURLToPath(new URL("./.orb-handoff-", import.meta.url)));
  const src = fileURLToPath(new URL("../src/orb/orb-handoff-watch.ts", import.meta.url));
  const entry = join(directory, "entry.ts");
  await writeFile(entry, `export * from ${JSON.stringify(src)};\n`);
  const outfile = join(directory, "bundle.mjs");
  await build({ entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm" });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const watch = await load();

/** A page with only what the watcher touches: <html>'s children and a MutationObserver. */
function fakePage() {
  const children = new Set();
  const observers = new Set();
  globalThis.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
    }
  };
  const notify = () => [...observers].forEach((observer) => observer.callback([]));
  const doc = {
    documentElement: {},
    querySelector: (selector) =>
      selector === watch.HANDOFF_ASK_SELECTOR && children.has("ask") ? {} : null,
  };
  return {
    doc,
    observers,
    showCard: () => (children.add("ask"), notify()),
    removeCard: () => (children.delete("ask"), notify()),
    otherChange: () => notify(),
  };
}

test("the Working pill steps aside only while the hand-off card is up", () => {
  for (const state of ["thinking", "working", "needs", "paused", "done", "error"])
    assert.equal(watch.handoffHidesRun(state, true), true, state);
  for (const state of ["thinking", "working", "needs"])
    assert.equal(watch.handoffHidesRun(state, false), false, state);
  assert.equal(watch.handoffHidesRun("listening", true), false);
});

test("the card appearing hides the pill and I'm done or Skip brings it straight back", () => {
  const page = fakePage();
  const seen = [];
  const stop = watch.watchHandoffAsk(page.doc, (on) => seen.push(on));
  assert.deepEqual(seen, [false], "starts with the page as it is");
  page.otherChange();
  assert.deepEqual(seen, [false], "unrelated changes are not reported");
  page.showCard();
  assert.deepEqual(seen, [false, true]);
  assert.equal(watch.handoffHidesRun("working", seen.at(-1)), true, "pill hidden during hand-off");
  page.removeCard();
  assert.deepEqual(seen, [false, true, false]);
  assert.equal(watch.handoffHidesRun("working", seen.at(-1)), false, "pill back after the answer");
  stop();
  assert.equal(page.observers.size, 0, "the watch is released with the overlay");
});

test("a card already on the page when the cursor loads hides the pill at once", () => {
  const page = fakePage();
  page.showCard();
  const seen = [];
  watch.watchHandoffAsk(page.doc, (on) => seen.push(on))();
  assert.deepEqual(seen, [true]);
});

// The single island: with the cursor overlay mounted, the engine hands it the ask over the shared
// isolated-world bus and the Working pill itself morphs into the request, then back.
async function loadIsland() {
  const directory = await mkdtemp(fileURLToPath(new URL("./.orb-island-", import.meta.url)));
  const src = fileURLToPath(new URL("../src/orb/orb-handoff-island.ts", import.meta.url));
  const entry = join(directory, "entry.ts");
  await writeFile(entry, `export * from ${JSON.stringify(src)};\n`);
  const outfile = join(directory, "bundle.mjs");
  await build({ entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm" });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const islandModule = await loadIsland();

function fakeNode(tag) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(),
    attributes: {},
    children: [],
    value: "",
    textContent: "",
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(kind, run) {
      (listeners[kind] ??= []).push(run);
    },
    fire(kind, event = {}) {
      for (const run of listeners[kind] ?? []) run({ stopPropagation() {}, ...event });
    },
    append(...kids) {
      this.children.push(...kids);
    },
  };
}

function makeIsland() {
  const made = [];
  const doc = {
    createElement: (tag) => {
      const node = fakeNode(tag);
      made.push(node);
      return node;
    },
  };
  const sent = [];
  let changes = 0;
  const island = new islandModule.HandoffIsland(
    doc,
    () => changes++,
    (tabId, answer) => sent.push({ tabId, answer }),
  );
  const buttons = made.filter((node) => node.tagName === "BUTTON");
  return {
    island,
    sent,
    changes: () => changes,
    made,
    field: made.find((node) => node.tagName === "INPUT"),
    done: buttons.find((node) => node.className === "done"),
    skip: buttons.find((node) => node.className === "cancel"),
  };
}

test("a hand-off fills the island's own view; no second card is built", () => {
  const t = makeIsland();
  const before = t.made.length;
  t.island.handle({ tabId: 7, message: "Please solve the hCaptcha" });
  assert.equal(t.island.active, true);
  assert.equal(t.made.length, before, "showing the ask creates no new element");
  assert.equal(t.island.view.children[0].textContent, "Please solve the hCaptcha");
  assert.equal(t.field.placeholder, "Or type the answer here…");
  assert.equal(t.done.textContent, "I'm done");
  assert.equal(t.changes(), 1, "the overlay morphs once into the ask");
});

test("I'm done, a typed answer with Enter, Skip and Esc answer the engine and morph back", () => {
  const cases = [
    [(t) => t.done.fire("click"), "done"],
    [(t) => ((t.field.value = "  42 "), t.done.fire("click")), { answer: "42" }],
    [
      (t) => ((t.field.value = "abc"), t.field.fire("keydown", { key: "Enter" })),
      { answer: "abc" },
    ],
    [(t) => t.skip.fire("click"), "cancelled"],
    [(t) => t.field.fire("keydown", { key: "Escape" }), "cancelled"],
  ];
  for (const [act, answer] of cases) {
    const t = makeIsland();
    t.island.handle({ tabId: 3, message: "Sign in" });
    act(t);
    assert.deepEqual(t.sent, [{ tabId: 3, answer }]);
    assert.equal(t.island.active, false, "the island is the Working pill again");
    assert.equal(t.changes(), 2);
    t.done.fire("click");
    assert.equal(t.sent.length, 1, "a second click after the answer sends nothing");
  }
});

test("the engine ending the hand-off restores the island without an answer", () => {
  const t = makeIsland();
  t.island.handle({ tabId: 1, message: "Approve", confirm: "Pay $42.10" });
  assert.equal(t.done.textContent, "Pay $42.10");
  t.island.handle({ clear: true });
  assert.equal(t.island.active, false);
  assert.deepEqual(t.sent, []);
  t.island.handle({ clear: true });
  assert.equal(t.changes(), 2, "a clear with nothing asked changes nothing");
});

test("the asking island grows in place, or sits beside the target, inside the viewport", () => {
  const viewport = { w: 1280, h: 720 };
  const size = { w: 320, h: 120 };
  const grown = islandModule.islandPlace({ from: { x: 1100, y: 680 }, size, viewport });
  assert.deepEqual(grown, { x: 1280 - 320 - 16, y: 720 - 120 - 16 });
  const box = { x: 100, y: 100, width: 300, height: 80 };
  assert.deepEqual(islandModule.islandPlace({ box, from: grown, size, viewport }), {
    x: 100,
    y: 192,
  });
});

test("the overlay owns the ask on the bus and the island adds no branded marker", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const overlay = await read("../src/orb/orb-overlay.ts");
  const island = await read("../src/orb/orb-handoff-island.ts");
  assert.match(overlay, /setOverlayTakesHandoff\(true\)/);
  assert.match(overlay, /setOverlayTakesHandoff\(false\)/);
  assert.match(
    overlay,
    /this\.pill\.append\([^)]*this\.island\.view\)/,
    "the ask lives in the pill",
  );
  for (const source of [overlay, island])
    assert.doesNotMatch(source, /data-graft|data-ux-|setAttribute\("id"|\.id = "graft/);
  assert.doesNotMatch(island, /createElement\("iframe"\)|documentElement/);
});
