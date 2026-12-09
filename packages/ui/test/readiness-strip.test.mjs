import assert from "node:assert/strict";
import test from "node:test";
import { flagNoticeText, joinPlain, platformMissingFlags } from "../dist/readiness-strip.js";

const WINDOWS_FLAG = "--disable-features=CalculateNativeWinOcclusion";
const MAC_FLAGS = ["--extensions-on-chrome-urls", "--disable-renderer-backgrounding"];

test("the notice lists plain benefits and never a Windows flag on macOS", () => {
  assert.equal(joinPlain(["a"]), "a");
  assert.equal(joinPlain(["a", "b"]), "a and b");
  assert.equal(joinPlain(["a", "b", "c"]), "a, b and c");
  assert.deepEqual(platformMissingFlags([...MAC_FLAGS, WINDOWS_FLAG], "MacIntel"), MAC_FLAGS);
  assert.deepEqual(platformMissingFlags([...MAC_FLAGS, WINDOWS_FLAG], "linux"), MAC_FLAGS);
  assert.deepEqual(platformMissingFlags([...MAC_FLAGS, WINDOWS_FLAG], "win32"), [
    ...MAC_FLAGS,
    WINDOWS_FLAG,
  ]);
  const text = flagNoticeText(platformMissingFlags([...MAC_FLAGS, WINDOWS_FLAG], "MacIntel"));
  assert.match(text, /working on chrome:\/\/ pages/);
  assert.match(text, /background tabs at full speed/);
  assert.doesNotMatch(text, /Windows/);
  assert.doesNotMatch(text, /--disable-features/);
});

test("the notice says Graft, not Chrome, can keep working", () => {
  assert.match(flagNoticeText(MAC_FLAGS), /^Optional: Graft can also keep /);
});

// Dismissing the notice hides it for that flag set only; the Mac launcher card stays in
// Manage → Setup / Health regardless, so the option is never lost.
test("the Mac launcher stays in Setup / Health after the notice is dismissed", async () => {
  const store = new Map([["graftFlagsNoticeDismissed", MAC_FLAGS.join(" ")]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { platform: "MacIntel", userAgent: "Mac" },
  });
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ReadinessStrip } = await import("../dist/readiness-strip.js");
  const { SetupHealthSettings } = await import("../dist/management-settings.js");
  const strip = createElement(ReadinessStrip, {
    connected: true,
    missingChromeFlags: MAC_FLAGS,
    platform: "MacIntel",
  });
  assert.equal(renderToStaticMarkup(strip), "");
  const settings = renderToStaticMarkup(
    createElement(SetupHealthSettings, { connectionLabel: "On", theme: "dark" }),
  );
  assert.match(settings, /mac-launcher-card/);
  assert.match(settings, /graft setup --quiet-bar/);
});
