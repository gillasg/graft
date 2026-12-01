import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

async function mark() {
  const directory = await mkdtemp(join(tmpdir(), "graft-unified-"));
  const outfile = join(directory, "bundle.mjs");
  await build({
    entryPoints: [
      fileURLToPath(
        new URL("../../../browser/packages/engine/src/cursor-mark.ts", import.meta.url),
      ),
    ],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const module = await import(pathToFileURL(outfile).href);
  await rm(directory, { recursive: true, force: true });
  return module;
}

test("the extension overlay is the one marked overlay, hidden from the accessibility tree", async () => {
  const source = await read("../src/orb/orb-overlay.ts");
  assert.match(source, /setAttribute\(UNIFIED_OVERLAY_ATTR, UNIFIED_OVERLAY_VALUE\)/);
  assert.match(source, /setAttribute\("aria-hidden", "true"\)/);
  assert.doesNotMatch(source, /aria-modal|\.inert\s*=|setAttribute\("inert"/);
  const { UNIFIED_OVERLAY_ATTR } = await mark();
  // One opaque marker for every overlay host: nothing in it names Graft, browserkit or "ux".
  assert.equal(UNIFIED_OVERLAY_ATTR, "data-v-7f3a2c1e");
  assert.doesNotMatch(UNIFIED_OVERLAY_ATTR, /graft|browserkit|aeon|ux/i);
});

test("the page painter never shows a second pill beside the extension overlay", async () => {
  const page = await read("../../../browser/packages/engine/src/cursor-page.ts");
  assert.match(page, /\.orb \.p\{display:none!important\}/);
  // The painter hides its pill only while the overlay says it owns it: never two, never none.
  assert.match(page, /bus\.overlayOwnsPill === true/);
  assert.match(page, /addEventListener\(OWNER_EVENT/);
  assert.match(page, /CAPTION_EVENT/);
  const overlay = await read("../src/orb/orb-overlay.ts");
  // The overlay pill stays up while the agent acts and takes the painter's caption.
  assert.doesNotMatch(overlay, /this\.label !== "" && !this\.acting/);
  assert.match(overlay, /addEventListener\(CURSOR_CAPTION_EVENT/);
});

test("the working overlay comes back after back/forward navigation", async () => {
  const content = await read("../src/orb/orb-content.ts");
  assert.match(content, /addEventListener\("pageshow"/);
  assert.match(content, /ORB_RESTORE/);
});

test("the working pill rides beside the cursor tip, flipped and clamped inside the viewport", async () => {
  const { pillBeside } = await mark();
  const view = { w: 1280, h: 800 };
  const size = { w: 200, h: 34 };
  // Down and to the right of the tip, wherever the cursor is: one unit, never docked elsewhere.
  assert.deepEqual(pillBeside({ x: 600, y: 300 }, size, view), { x: 618, y: 320 });
  assert.deepEqual(pillBeside({ x: 40, y: 100 }, size, view), { x: 58, y: 120 });
  // Near the right edge it flips to the left of the tip; near the bottom, above it.
  assert.deepEqual(pillBeside({ x: 1200, y: 300 }, size, view), { x: 994, y: 320 });
  assert.deepEqual(pillBeside({ x: 600, y: 790 }, size, view), { x: 618, y: 750 });
  // In a corner it does both and stays fully on screen; the tip itself is never covered.
  const corner = pillBeside({ x: 1275, y: 795 }, size, view);
  assert.ok(corner.x >= 8 && corner.x + size.w <= view.w - 8);
  assert.ok(corner.y >= 8 && corner.y + size.h <= view.h - 8);
  assert.ok(corner.x + size.w <= 1275 && corner.y + size.h <= 795);
  // A viewport narrower than the pill keeps it at the left edge rather than off screen.
  assert.equal(pillBeside({ x: 100, y: 100 }, size, { w: 150, h: 800 }).x, 8);
});

test("the folded bar is the one box riding beside the cursor, never waiting at home", async () => {
  const overlay = await read("../src/orb/orb-overlay.ts");
  const place = overlay.match(/private boxPlace[\s\S]*?\n\s{2}\}/)?.[0] ?? "";
  assert.match(place, /pillBeside\(at, size, view, EDGE\)/);
  assert.doesNotMatch(place, /this\.home\(\)|this\.acting/);
  assert.doesNotMatch(overlay, /dockedPill|pillDodge|this\.pill\b/);
  // It tells the painter whether it owns the working surface, and hands it back when it goes.
  assert.match(overlay, /setOverlayOwnsPill\(!this\.recording && owns\)/);
  assert.match(overlay.slice(overlay.indexOf("destroy(): void")), /setOverlayOwnsPill\(false\)/);
});

test("one frame is the whole box: no second pill element, one morph curve", async () => {
  const overlay = await read("../src/orb/orb-overlay.ts");
  const style = await read("../src/orb/orb-overlay-style.ts");
  assert.equal(overlay.match(/document\.createElement\("iframe"\)/g)?.length, 1);
  assert.doesNotMatch(overlay, /createElement\("div"\)[^\n]*pill|className = "pill"/);
  assert.match(overlay, /layer\.append\(this\.hit, this\.frame\)/);
  assert.doesNotMatch(style, /\.pill\b/);
  assert.match(style, /width \.38s cubic-bezier\(\.16, 1, \.3, 1\)/);
  assert.match(style, /height \.38s cubic-bezier\(\.16, 1, \.3, 1\)/);
});

test("the box has a dark scheme and dark scrollbars", async () => {
  const css = await read("../orb.css");
  const island = css.slice(css.indexOf(".island {"), css.indexOf("}", css.indexOf(".island {")));
  assert.match(island, /color-scheme: dark/);
  assert.match(island, /scrollbar-width: thin/);
  assert.match(island, /scrollbar-color: var\(--graft-island-line-strong\) transparent/);
  assert.match(css, /::-webkit-scrollbar-thumb \{[^}]*var\(--graft-island-line-strong\)/);
  assert.match(css, /::-webkit-scrollbar-track/);
});

test("the preview tile is a fixed, clipped box that hides a missing image", async () => {
  const css = await read("../orb.css");
  const thumb = css.slice(css.indexOf(".graft-preview-thumb {"));
  assert.match(thumb.slice(0, thumb.indexOf("}")), /overflow: hidden/);
  assert.match(thumb.slice(0, thumb.indexOf("}")), /height: 28px/);
  assert.match(css, /\.graft-browser-preview img \{[^}]*object-fit: cover/);
  assert.match(
    css,
    /img:not\(\[src\]\),\s*\.graft-browser-preview img\[src=""\] \{\s*visibility: hidden/,
  );
});
