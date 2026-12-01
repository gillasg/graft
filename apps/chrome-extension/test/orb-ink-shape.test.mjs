import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const block = (css, selector) => css.slice(css.indexOf(selector + " {")).split("}")[0];

test("the box keeps one 18px shape and no background dots", () => {
  const orb = read("orb.css");
  const ink = read("orb-ink.css");
  assert.match(block(orb, ".island"), /border-radius: 18px;/);
  assert.doesNotMatch(block(orb, ".island"), /r-full|999px/);
  assert.doesNotMatch(ink, /\.island::before/);
  assert.doesNotMatch(ink, /border-radius: 24px/);
});

test("the typing row has no dots and the one panel button is the diagonal ↗", () => {
  const view = read("src/orb/orb-view.tsx");
  const bars = read("src/orb/orb-bars.tsx");
  assert.doesNotMatch(view, /<InkDots/);
  assert.match(bars, /popOut: "M6 4\.5h5\.5V10M11\.5 4\.5 4\.5 11\.5"/);
  assert.doesNotMatch(view + bars, /M3 4\.5h10M3 8h10M3 11\.5h10|☰|Continue in panel/);
});

test("the working bar uses the 2x2 ink wave and the hit target has no grab hand or tooltip", () => {
  const overlay = read("src/orb/orb-overlay.ts");
  const style = read("src/orb/orb-overlay-style.ts");
  const ink = read("orb-ink.css");
  const bars = read("src/orb/orb-bars.tsx");
  assert.doesNotMatch(overlay, /this\.hit\.title/);
  assert.match(bars, /<InkDots live=\{live\} \/>/);
  assert.match(ink, /grid-template-columns: 3px 3px;\s*gap: 3px;/);
  assert.match(ink, /@keyframes ink-wave/);
  assert.doesNotMatch(style, /cursor: grab|ink-breathe/);
  assert.match(
    style,
    /:host\(\[data-run\]\) \.hit, :host\(\[data-open\]\) \.hit \{ display: none; \}/,
  );
});

test("working hides context chips and finished runs re-expand the box in place", () => {
  const ink = read("orb-ink.css");
  const overlay = read("src/orb/orb-overlay.ts");
  assert.doesNotMatch(ink, /\.island\[data-state="working"\] \.isl-context/);
  assert.match(
    overlay,
    /const expandAnswer = \(state === "done" \|\| state === "error"\) && wasRunning;/,
  );
  assert.match(
    overlay,
    /if \(\(state === "needs" \|\| expandAnswer\) && !this\.open\) this\.showBubble\(false\);/,
  );
  assert.match(overlay, /if \(this\.open && this\.anchor\)\s*return anchoredPlace\(/);
  const cursorPage = read("../../browser/packages/engine/src/cursor-page.ts");
  assert.match(
    cursorPage,
    /function applySummon[\s\S]*state\.cursorShown = true;\s*state\.cursor\.style\.opacity = "1";/,
  );
});
