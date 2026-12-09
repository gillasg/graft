// The agent's cursor and its working pill are one unit: the painter never shows a lone agent
// cursor, keeps the pill beside the tip (flipped and clamped inside the viewport), hides its own
// pill only while the extension overlay owns it, and brings both straight back when the driven
// tab loads a new page. Runs the real painter source on a linkedom document.
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { CURSOR_PILL_OWNER_EVENT } from "../dist/cursor-bus.js";
import { CURSOR_MARK, CURSOR_TOKEN_CSS } from "../dist/cursor-mark.js";
import { cursorFunctionSource } from "../dist/cursor-page.js";

function page(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { window, document } = parseHTML("<!doctype html><html><head></head><body></body></html>");
  const scope = {
    document,
    MutationObserver:
      window.MutationObserver ??
      class {
        observe() {}
        disconnect() {}
      },
    scrollX: 0,
    scrollY: 0,
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame: (run) => setTimeout(() => run(performance.now()), 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: () => ({ matches: true }),
    addEventListener: () => undefined,
  };
  const saved = {};
  for (const [key, value] of Object.entries(scope)) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const proto = Object.getPrototypeOf(document.createElement("div"));
  if (!proto.getBoundingClientRect)
    proto.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 });
  delete globalThis.__cursorBus;
  t.after(() => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    delete globalThis.__cursorBus;
  });
  const apply = new Function("return " + cursorFunctionSource())();
  const paint = (update) => apply(update, CURSOR_TOKEN_CSS, CURSOR_MARK);
  const state = () => {
    // The host may live under body (see the reparented-host test): look in both roots.
    for (const root of [document.documentElement, document.body]) {
      if (!root) continue;
      for (const child of root.children) if (child.__s) return child.__s;
    }
    return undefined;
  };
  return { paint, state, document };
}

const pillOn = (s) => s.pill.classList.contains("on");

test("an agent cursor always comes with its pill, even with no caption yet", (t) => {
  const { paint, state } = page(t);
  paint({ x: 400, y: 300, press: false });
  const s = state();
  assert.equal(s.agent, true);
  assert.equal(s.cursor.style.opacity, "1");
  assert.equal(pillOn(s), true, "never a lone agent cursor");
  assert.equal(s.text.textContent, "Working");
});

test("a caption's moment passes but the pill stays beside the driving cursor", (t) => {
  const { paint, state } = page(t);
  paint({ x: 400, y: 300, caption: "Clicking Add to cart", transient: true });
  const s = state();
  assert.equal(s.text.textContent, "Clicking Add to cart");
  t.mock.timers.tick(2100);
  assert.equal(pillOn(s), true);
  assert.equal(s.text.textContent, "Working");
  // A non-action caption too: after 6 s it says Working, still beside the cursor.
  paint({ caption: "Reading the page" });
  t.mock.timers.tick(6100);
  assert.equal(pillOn(s), true);
  assert.equal(s.text.textContent, "Working");
  // Once the agent lets go, the pill goes with it.
  paint({ release: true });
  assert.equal(pillOn(s), false);
});

test("a new page in a driven tab shows the cursor and its pill at the agent's last point", (t) => {
  const { paint, state } = page(t);
  paint({
    glow: true,
    glowOnly: true,
    resume: true,
    start: { x: 320, y: 210 },
    caption: "Opening amazon.in",
    soft: true,
  });
  const s = state();
  assert.equal(s.cursor.style.opacity, "1", "glowOnly must not hide a resumed cursor");
  assert.equal(s.cursor.style.transform, "translate(320px,210px)");
  assert.equal(s.agent, true);
  assert.equal(pillOn(s), true);
  assert.equal(s.text.textContent, "Opening amazon.in");
});

test("resume takes over a summoned cursor parked at home, but not a cursor the agent drives", (t) => {
  const { paint, state } = page(t);
  paint({ x: 56, y: 744, summon: true, place: true });
  const s = state();
  assert.equal(s.agent, false);
  paint({ resume: true, start: { x: 500, y: 260 }, caption: "Working", soft: true });
  assert.equal(s.agent, true);
  assert.equal(s.cursor.style.transform, "translate(500px,260px)");
  paint({ x: 600, y: 300 });
  paint({ resume: true, start: { x: 10, y: 10 }, soft: true });
  assert.equal(
    s.cursor.style.transform,
    "translate(600px,300px)",
    "a live cursor is not yanked back",
  );
});

test("the painter hides its pill only while the overlay owns it, so there is always one", (t) => {
  const { paint, state } = page(t);
  paint({ x: 400, y: 300, caption: "Scrolling down" });
  const s = state();
  const bus = globalThis.__cursorBus;
  const handed = [];
  bus.addEventListener("cursor-overlay-caption", (event) => handed.push(event.detail.text));
  bus.overlayOwnsPill = true;
  bus.dispatchEvent(new CustomEvent(CURSOR_PILL_OWNER_EVENT, { detail: { owns: true } }));
  assert.equal(s.wrap.classList.contains("orb"), true, "the overlay's pill is the one shown");
  assert.deepEqual(handed, ["Scrolling down"], "the overlay gets the caption it now shows");
  bus.overlayOwnsPill = false;
  bus.dispatchEvent(new CustomEvent(CURSOR_PILL_OWNER_EVENT, { detail: { owns: false } }));
  assert.equal(s.wrap.classList.contains("orb"), false);
  assert.equal(pillOn(s), true, "handed back, the painter's own pill shows at once");
});

test("the pill sits down-right of the tip and flips inside the viewport at the edges", (t) => {
  const { paint, state } = page(t);
  paint({ x: 400, y: 300, caption: "Working" });
  const s = state();
  assert.equal(s.pill.style.left, "18px");
  assert.equal(s.pill.style.top, "20px");
  paint({ x: 1270, y: 790, place: true });
  assert.ok(parseFloat(s.pill.style.left) < 0, "flipped to the left of the tip");
  assert.ok(parseFloat(s.pill.style.top) < 0, "flipped above the tip");
  assert.ok(1270 + parseFloat(s.pill.style.left) >= 8, "still inside the viewport");
});

test("a non-pointer caption shows its cursor with the pill, never a pill alone", (t) => {
  const { paint, state } = page(t);
  // Attach paints the glow with glowOnly, which hides a cursor nobody has shown yet. The first
  // step in the tab is then a read (no pointer point): its caption must bring the cursor too.
  paint({ glow: true, glowOnly: true });
  paint({ caption: "Reading the page", soft: true });
  const s = state();
  assert.equal(pillOn(s), true, "the read's pill is up");
  assert.equal(s.cursorShown, true, "the cursor is shown with its pill");
  assert.equal(s.cursor.style.opacity, "1");
  assert.equal(s.agent, true, "a caption from the agent's step is the agent driving");
  // The caption's moment passes: the pill settles to Working beside the shown cursor.
  t.mock.timers.tick(6100);
  assert.equal(pillOn(s), true);
  assert.equal(s.text.textContent, "Working");
  assert.equal(s.cursor.style.opacity, "1", "never a pill without its cursor");
  // The terminal release takes pill and cursor presentation away together.
  paint({ release: true });
  assert.equal(pillOn(s), false);
});

test("a paint landing during the removal fade cancels the fade instead of vanishing under it", (t) => {
  const { paint, state, document } = page(t);
  paint({ x: 400, y: 300, caption: "Working" });
  const s = state();
  const host = [...document.documentElement.children].find((child) => child.__s === s);
  // The worker's removal fades the host out over 320ms; a fresh paint in that window (a step
  // racing the end of a run) must revive the whole host, not paint into an invisible one.
  host.style.opacity = "0";
  host.__cursorRemoveTimer = setTimeout(() => host.remove(), 320);
  paint({ x: 500, y: 320, caption: "Working again" });
  t.mock.timers.tick(400);
  assert.ok(
    [...document.documentElement.children].includes(host),
    "the host survived the fade it cancelled",
  );
  assert.equal(host.style.opacity, "", "the fade-out is undone");
  assert.equal(s.text.textContent, "Working again");
  assert.equal(pillOn(s), true);
});

test("a host reparented under body is reused, not duplicated, by the next paint", (t) => {
  const { paint, state, document } = page(t);
  paint({ x: 400, y: 300, caption: "Working" });
  const s = state();
  const host = [...document.documentElement.children].find((child) => child.__s === s);
  // The browser or the page itself can move the host under <body> between paints (mount during
  // parse, a framework clearing documentElement's children). The painter must find it there.
  document.body.append(host);
  paint({ x: 500, y: 320, caption: "Still working" });
  const hosts = [...document.documentElement.children, ...document.body.children].filter(
    (child) => child.__cursorSurface,
  );
  assert.equal(hosts.length, 1, "one host on the page, not a duplicate beside the moved one");
  assert.equal(hosts[0], host);
  assert.equal(state(), s, "the same painter state carries on");
  assert.equal(s.text.textContent, "Still working");
  assert.equal(pillOn(s), true);
});

test("a duplicate host beside the reused one is taken down with its listeners", (t) => {
  const { paint, state, document } = page(t);
  paint({ x: 400, y: 300, caption: "Working" });
  const s = state();
  let tornDown = false;
  const duplicate = document.createElement("div");
  Object.defineProperty(duplicate, "__cursorSurface", { value: true });
  duplicate.__s = {
    teardown: () => {
      tornDown = true;
    },
  };
  document.body.append(duplicate);
  paint({ x: 500, y: 320, caption: "Still working" });
  assert.equal(tornDown, true, "the duplicate's listeners leave with its host");
  assert.equal(duplicate.parentNode, null, "no second host stays up beside the live one");
  assert.equal(state(), s, "the live host is the one that was reused");
  assert.equal(s.text.textContent, "Still working");
  assert.equal(pillOn(s), true);
});

test("the pill hugs its words and never docks away from the cursor", () => {
  const source = cursorFunctionSource();
  assert.match(source, /\.p\{position:absolute;[^}]*width:max-content;min-width:0;max-width:360px/);
  assert.doesNotMatch(source, /pillDodge|dockPill|\.p\.dock/);
  assert.match(source, /function pillBeside/);
});
