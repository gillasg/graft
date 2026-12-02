// page.batch's check step used a synthetic pointer click alone; a styled checkbox could ignore it
// while its own DOM activation still worked. The page-side 'activate' mode is that fallback.
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { browserControlsApi } from "../dist/code-api-controls.js";

const start = browserControlsApi.indexOf("function __pageControls(");
const end = browserControlsApi.indexOf("\n// Frames worth reading", start);
const source = browserControlsApi.slice(start, end);

function load(html) {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const run = new Function(
    "document",
    "getComputedStyle",
    "Event",
    `${source}; return (arg) => __pageControls(arg);`,
  )(document, () => ({ visibility: "visible", display: "block", opacity: "1" }), Event);
  return { document, run };
}

test("activate clicks the tagged control and reports its new state", () => {
  const { document, run } = load('<input type="checkbox" data-v-a41c7e22="t1">');
  const box = document.querySelector("input");
  let checked = false;
  Object.defineProperty(box, "checked", {
    configurable: true,
    get: () => checked,
    set: (value) => {
      checked = Boolean(value);
    },
  });
  box.click = () => {
    checked = !checked;
  };
  assert.equal(box.checked, false);
  const result = run({ mode: "activate", token: "t1" });
  assert.equal(result.activated, true);
  assert.equal(box.checked, true);
  assert.equal(result.checked, true);
});

test("activate names a stale tag instead of guessing", () => {
  const { run } = load("<p>nothing tagged</p>");
  assert.throws(() => run({ mode: "activate", token: "gone" }), /STALE_REF/);
});
