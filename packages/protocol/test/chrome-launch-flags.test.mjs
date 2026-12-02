import assert from "node:assert/strict";
import test from "node:test";
import {
  CHROME_FLAGS,
  CHROME_LAUNCH_FLAGS,
  chromeFlagSummary,
  chromeFlagsFor,
  chromeRelaunchCommand,
  mergeChromeFlags,
  missingChromeFlags,
} from "../dist/index.js";

const WINDOWS_FLAG = "--disable-features=CalculateNativeWinOcclusion";

test("the canonical list is the six decided flags, none a stealth tell", () => {
  assert.deepEqual(CHROME_FLAGS, [
    "--extensions-on-chrome-urls",
    "--silent-debugger-extension-api",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-features=CalculateNativeWinOcclusion",
  ]);
  for (const item of CHROME_LAUNCH_FLAGS) assert.ok(item.purpose.length > 0);
  for (const bad of ["--test-type", "--no-sandbox"])
    assert.ok(!CHROME_FLAGS.some((flag) => flag.startsWith(bad)));
});

test("merging folds into an existing --disable-features list and never duplicates", () => {
  const merged = mergeChromeFlags(["--profile-directory=A", "--disable-features=Foo"]);
  assert.deepEqual(
    merged.filter((arg) => arg.startsWith("--disable-features=")),
    ["--disable-features=Foo,CalculateNativeWinOcclusion"],
  );
  assert.equal(merged[0], "--profile-directory=A");
  assert.deepEqual(mergeChromeFlags(merged), merged);
  const twoLists = mergeChromeFlags(["--disable-features=A", "--disable-features=B,A"]);
  assert.deepEqual(
    twoLists.filter((arg) => arg.startsWith("--disable-features=")),
    ["--disable-features=A,B,CalculateNativeWinOcclusion"],
  );
});

test("missing-flag detection reads the feature inside a merged list", () => {
  const line = `chrome ${CHROME_FLAGS.slice(0, 5).join(" ")} --disable-features=Foo,CalculateNativeWinOcclusion`;
  assert.deepEqual(missingChromeFlags([line]), []);
  assert.deepEqual(missingChromeFlags(["chrome --disable-features=Foo"]), CHROME_FLAGS);
  assert.deepEqual(missingChromeFlags([]), CHROME_FLAGS);
  assert.deepEqual(missingChromeFlags(["chrome --silent-debugger-extension-api-x"]), CHROME_FLAGS);
});

test("the relaunch command is copy-pasteable on each OS, without another OS's flags", () => {
  const mac = CHROME_FLAGS.filter((flag) => flag !== WINDOWS_FLAG).join(" ");
  assert.equal(chromeRelaunchCommand("darwin"), `open -na "Google Chrome" --args ${mac}`);
  assert.equal(chromeRelaunchCommand("MacIntel"), `open -na "Google Chrome" --args ${mac}`);
  assert.equal(chromeRelaunchCommand("linux"), `google-chrome ${mac}`);
  assert.equal(
    chromeRelaunchCommand("win32"),
    `Start-Process chrome.exe -ArgumentList ${CHROME_FLAGS.map((f) => `'${f}'`).join(",")}`,
  );
  assert.equal(chromeRelaunchCommand("Windows"), chromeRelaunchCommand("win32"));
});

test("only Windows gets the occlusion flag; the notice's words are plain", () => {
  assert.deepEqual(
    chromeFlagsFor("darwin"),
    CHROME_FLAGS.filter((f) => f !== WINDOWS_FLAG),
  );
  assert.deepEqual(
    chromeFlagsFor("linux"),
    CHROME_FLAGS.filter((f) => f !== WINDOWS_FLAG),
  );
  assert.deepEqual(chromeFlagsFor("win32"), [...CHROME_FLAGS]);
  for (const item of CHROME_LAUNCH_FLAGS) {
    assert.ok(item.summary.length > 0);
    assert.equal(chromeFlagSummary(item.flag), item.summary);
  }
  assert.match(chromeFlagSummary(WINDOWS_FLAG), /Windows/);
  assert.equal(chromeFlagSummary("--not-a-flag"), "--not-a-flag");
});
