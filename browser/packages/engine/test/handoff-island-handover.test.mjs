// With the extension's cursor overlay mounted, the hand-off ask goes to its island over the shared
// isolated-world bus and the page gets no card; without it, the standalone card is drawn as before.
import assert from "node:assert/strict";
import test from "node:test";
import { removeAsk, showAsk } from "../dist/native-browser-ask.js";
import { CURSOR_HANDOFF_EVENT, cursorBus, setOverlayTakesHandoff } from "../dist/cursor-bus.js";

function page() {
  const mounted = [];
  const node = () => ({
    style: {},
    setAttribute() {},
    addEventListener() {},
    dispatchEvent() {},
    remove() {},
    append() {},
    attachShadow: () => node(),
    getBoundingClientRect: () => ({ width: 320, height: 96 }),
  });
  globalThis.window = { innerWidth: 1280, innerHeight: 720, addEventListener() {} };
  globalThis.document = {
    querySelector: () => null,
    createElement: () => node(),
    documentElement: { append: (host) => mounted.push(host) },
  };
  return { mounted };
}

test("a mounted overlay takes the ask: no card on the page, then a clear ends it", () => {
  const seen = [];
  cursorBus().addEventListener(CURSOR_HANDOFF_EVENT, (event) => seen.push(event.detail));
  setOverlayTakesHandoff(true);
  const { mounted } = page();
  showAsk({
    style: "css",
    tabId: 4,
    message: "Please solve the hCaptcha",
    box: { x: 1, y: 2, width: 3, height: 4 },
  });
  assert.equal(mounted.length, 0, "no second card");
  assert.deepEqual(seen, [
    { tabId: 4, message: "Please solve the hCaptcha", box: { x: 1, y: 2, width: 3, height: 4 } },
  ]);
  removeAsk();
  assert.deepEqual(seen.at(-1), { clear: true });
  setOverlayTakesHandoff(false);
});

test("without the overlay the standalone card is drawn exactly as before", () => {
  setOverlayTakesHandoff(false);
  const { mounted } = page();
  showAsk({ style: "", tabId: 1, message: "Sign in" });
  assert.equal(mounted.length, 1);
});
