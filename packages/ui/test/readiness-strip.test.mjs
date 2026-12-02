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
