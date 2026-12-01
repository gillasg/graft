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

test("a hand-off request is read off the bus; a clear or a bad tab ends it", () => {
  const request = islandModule.handoffRequest({
    tabId: 7,
    message: "Please solve the hCaptcha",
    confirm: "Pay $42.10",
    box: { x: 1, y: 2, width: 3, height: 4 },
  });
  assert.deepEqual(request, {
    tabId: 7,
    message: "Please solve the hCaptcha",
    confirm: "Pay $42.10",
    box: { x: 1, y: 2, width: 3, height: 4 },
  });
  assert.equal(islandModule.handoffRequest({ tabId: 7 }).message, "Graft needs you in this tab.");
  assert.equal(islandModule.handoffRequest({ clear: true }), undefined);
  assert.equal(islandModule.handoffRequest({ tabId: "7", message: "x" }), undefined);
  assert.equal(islandModule.handoffRequest(null), undefined);
});

test("the answer field shows only when the ask wants something typed", () => {
  for (const ask of [
    "Enter the 6-digit code we sent",
    "Type the OTP from your phone",
    "Which plan should I pick?",
    "Choose a seat",
  ])
    assert.equal(islandModule.wantsTypedAnswer(ask), true, ask);
  for (const ask of ["Please solve the hCaptcha", "Sign in to continue", "Approve the payment"])
    assert.equal(islandModule.wantsTypedAnswer(ask), false, ask);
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

test("the overlay owns the ask on the bus and hands it to its one box, no second surface", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const overlay = await read("../src/orb/orb-overlay.ts");
  const island = await read("../src/orb/orb-handoff-island.ts");
  assert.match(overlay, /setOverlayTakesHandoff\(true\)/);
  assert.match(overlay, /setOverlayTakesHandoff\(false\)/);
  assert.match(overlay, /this\.handoff = handoffRequest\(/);
  assert.match(overlay, /handoff: this\.handoff \?\? null/, "the ask goes to the box's frame");
  assert.doesNotMatch(overlay, /createElement\("div"\)[\s\S]*className = "pill"|this\.pill\b/);
  for (const source of [overlay, island])
    assert.doesNotMatch(source, /data-graft|data-ux-|setAttribute\("id"|\.id = "graft/);
  assert.doesNotMatch(island, /createElement|documentElement/);
});
