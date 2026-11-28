// The orb is Graft's own overlay: its host carries the one opaque overlay marker, which the engine
// leaves out of the page state the agent reads (browser/packages/engine/src/native-browser-overlay.ts).
// The marker names nothing a page could scan for.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the orb host carries the opaque overlay marker and no branded attribute", async () => {
  const source = await readFile(new URL("../src/orb/orb-overlay.ts", import.meta.url), "utf8");
  assert.match(source, /this\.host\.setAttribute\(UNIFIED_OVERLAY_ATTR, UNIFIED_OVERLAY_VALUE\);/);
  assert.doesNotMatch(source, /data-ux-|data-graft|data-uxb-|setAttribute\("id"|\.id = "graft/);
});
