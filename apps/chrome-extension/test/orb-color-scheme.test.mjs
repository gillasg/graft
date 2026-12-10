// The orb frame on a dark page: a framed document whose colour scheme is `normal` (or disagrees
// with the host) gets an opaque canvas from Chromium, which showed as a giant white rectangle
// behind the rounded box on x.com. The iframe style, orb.html's meta, orb.css's root rule and the
// reveal-time sync must all agree on both schemes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const block = (css, selector) => css.slice(css.indexOf(selector + " {")).split("}")[0];

test("the overlay iframe, orb.html and orb.css all declare light dark", () => {
  const style = read("src/orb/orb-overlay-style.ts");
  const iframe = style.match(/iframe \{[^}]*color-scheme: light dark;[^}]*\}/)?.[0] ?? "";
  assert.ok(iframe, "the overlay iframe declares both colour schemes");
  assert.doesNotMatch(style, /color-scheme: normal/);

  const html = read("orb.html");
  assert.match(html, /<meta name="color-scheme" content="light dark" \/>/);
  assert.doesNotMatch(html, /content="normal"/);

  const css = read("orb.css");
  assert.match(block(css, ":root,\nhtml"), /color-scheme: light dark !important;/);
  assert.doesNotMatch(css, /color-scheme: normal/);
  // The stale rationale must not claim the old `normal` value is what keeps the canvas clear.
  assert.doesNotMatch(css, /frame always keeps the page's\s+scheme/);
});

test("the reveal syncs the frame's scheme to the host page", () => {
  const source = read("src/orb/orb-overlay.ts");
  const reveal = source.slice(source.indexOf("private reveal(): void {"));
  assert.match(
    reveal,
    /getComputedStyle\(document\.documentElement\)\.colorScheme/,
    "the frame follows the host page's computed scheme",
  );
  assert.match(reveal, /scheme !== "normal" \? scheme : "light dark"/);
  assert.match(reveal, /this\.frame\.style\.colorScheme\s*=/);
});
