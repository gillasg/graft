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
