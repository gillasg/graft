// A tab whose page navigates or reloads mid-run gets the run's working pill back at once: orb.html
// keeps the pill state per tab in session storage, the worker hands it to the new page on restore,
// and the content script paints it before orb.html has even loaded. The working box hugs its words
// and an answer with a wide table gets a wider, viewport-clamped box.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

async function load() {
  const directory = await mkdtemp(fileURLToPath(new URL("./.orb-hydrate-", import.meta.url)));
  const src = fileURLToPath(new URL("../src/orb/", import.meta.url));
  const entry = join(directory, "entry.ts");
  await writeFile(
    entry,
    [
      `export { liveRunVisual, runVisualKey, RUN_VISUAL_MAX_AGE_MS } from ${JSON.stringify(src + "orb-messages.ts")};`,
      `export { boxWidth, framePlace, BOX_WIDTH } from ${JSON.stringify(src + "orb-overlay.ts")};`,
      "",
    ].join("\n"),
  );
  const outfile = join(directory, "bundle.mjs");
  await build({ entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm" });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const orb = await load();

test("only a run still going is handed to a reloaded page", () => {
  const now = 1_000_000_000;
  assert.equal(orb.runVisualKey(42), "graft-orb-visual:42");
  for (const state of ["thinking", "working", "needs", "paused"])
    assert.deepEqual(orb.liveRunVisual({ state, label: "Reading the page", at: now }, now), {
      state,
      label: "Reading the page",
      at: now,
    });
  for (const state of ["listening", "done", "error"])
    assert.equal(orb.liveRunVisual({ state, label: "x", at: now }, now), undefined, state);
  assert.equal(orb.liveRunVisual(undefined, now), undefined);
  assert.equal(orb.liveRunVisual({ state: "working", label: 3, at: now }, now), undefined);
  const stale = now - orb.RUN_VISUAL_MAX_AGE_MS - 1;
  assert.equal(orb.liveRunVisual({ state: "working", label: "x", at: stale }, now), undefined);
});

test("orb.html keeps the pill state, the worker restores it, the page paints it at once", async () => {
  const page = await read("../src/orb/orb-page.ts");
  const visual = page.slice(
    page.indexOf("function visual("),
    page.indexOf("async function keptRun"),
  );
  assert.match(visual, /chrome\.storage\.session[\s\S]*runVisualKey\(tabId\)/);
  // The new page's orb.html does not reset a running pill to Listening while it reconnects.
  assert.match(
    page,
    /const running = await keptRun\(\);\n\s*if \(!running\) visual\("listening", "Listening"\)/,
  );
  const worker = await read("../src/orb/orb-worker.ts");
  const restore = worker.slice(worker.indexOf("async function restore("));
  assert.match(restore.slice(0, 700), /liveRunVisual\(stored\[key\]\)/);
  assert.match(restore.slice(0, 700), /\.\.\.\(visual \? \{ visual \} : \{\}\)/);
  assert.match(
    worker,
    /onRemoved\.addListener\(\(tabId\) => \{\s*void chrome\.storage\.session\.remove\(runVisualKey\(tabId\)\)/,
  );
  const content = await read("../src/orb/orb-content.ts");
  const show = content.slice(
    content.indexOf("function mountOverlay("),
    content.indexOf("function toOverlay("),
  );
  assert.match(show, /liveRunVisual\(message\.visual\)/);
  assert.match(
    show,
    /overlay\.apply\(\{ kind: "graft\.orb\.visual", state: visual\.state, label: visual\.label \}\)/,
  );
});

test("the working box hugs its words, between 120px and the compose width", () => {
  assert.equal(orb.boxWidth("working", false, 186), 186);
  assert.equal(orb.boxWidth("working", false, 40), 120);
  assert.equal(orb.boxWidth("working", false, 900), orb.BOX_WIDTH.compose);
  assert.equal(orb.boxWidth("working", true, 900), orb.BOX_WIDTH.keyboard);
  assert.equal(orb.boxWidth("working", false, Number.NaN), orb.BOX_WIDTH.compose);
  assert.equal(orb.boxWidth("compose", false), 400);
  assert.equal(orb.boxWidth("answer", false), 440);
  assert.equal(orb.boxWidth("wide", false), 560);
});

test("the working bar hugs its words with no dead space", async () => {
  const css = await read("../orb.css");
  assert.doesNotMatch(css, /\.isl-keys \{/);
  const ink = await read("../orb-ink.css");
  const working = ink.slice(
    ink.indexOf('.island[data-state="working"] {'),
    ink.indexOf("}", ink.indexOf('.island[data-state="working"] {')),
  );
  assert.match(working, /width: max-content/);
  assert.match(working, /max-width: 400px/);
  const page = await read("../src/orb/orb-page-box.ts");
  assert.match(page, /const hugs = layout === "working" && island;/);
  assert.match(page, /hugs \? island\.getBoundingClientRect\(\)\.width \+ pad/);
});

test("a wide answer table scrolls in its strip and the box never outgrows the viewport", async () => {
  const css = await read("../orb.css");
  const wrap = css.slice(
    css.indexOf(".isl-table-wrap {"),
    css.indexOf("}", css.indexOf(".isl-table-wrap {")),
  );
  assert.match(wrap, /overflow-x: auto/);
  // A visible thin scrollbar is the cue that columns continue past the popup's edge.
  assert.match(wrap, /scrollbar-width: thin/);
  assert.match(css, /\.isl-table-wrap::-webkit-scrollbar/);
  assert.match(css, /\.isl-table td \{[\s\S]*?overflow-wrap: anywhere/);
  // The last column keeps a gap from the strip's edge, so its text never ends flush and clipped.
  const lastCell = css.slice(css.indexOf(".isl-table th:last-child"));
  assert.match(lastCell.slice(0, 120), /padding-right: 8px/);
  const overlay = await read("../src/orb/orb-overlay.ts");
  assert.match(overlay, /Math\.max\(WORKING_MIN, innerWidth - EDGE \* 2\)/);
  // 560px in a 500px viewport: the box sits 16px in from both edges.
  const place = orb.framePlace({
    at: { x: 100, y: 100 },
    width: Math.min(560, 500 - 32),
    height: 200,
    viewport: { width: 500, height: 800 },
    mode: "pointer",
  });
  assert.ok(place.left >= 16 && place.left + 468 <= 500 - 16 + 0.5);
  // The working pill parks 18px inside the bottom-right corner, wherever the pointer was, so
  // centred submit buttons (Cloudflare's Continue) stay uncovered.
  const working = orb.framePlace({
    at: { x: 640, y: 360 },
    width: 240,
    height: 32,
    viewport: { width: 1280, height: 720 },
    mode: "working",
  });
  assert.deepEqual(working, { left: 1280 - 240 - 18, top: 720 - 32 - 18, origin: "100% 100%" });
});
