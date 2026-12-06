// Drives one real Graft chat through the watch story and freezes a beat at each step into
// <out>/beats. Needs serve.mjs running. Usage: drive.mjs <out-dir>
//
// The model call is real: this is the one paid turn per re-stage. Everything after it is frozen
// DOM, so re-rendering the video never calls a model.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EXTENSION_ID, openBrowser, sleep, waitFor } from "../../scripts/stage-env.mjs";
import { saveBeat } from "../../scripts/snapshot.mjs";

const out = NodePath.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: drive.mjs <out-dir>");
const stage = JSON.parse(NodeFS.readFileSync(NodePath.join(out, "stage.json"), "utf8"));
NodeFS.rmSync(NodePath.join(out, "beats"), { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(out, "shots"), { recursive: true });

const { browser, page } = await openBrowser(stage.chromePort);
const started = Date.now();
const beat = async (name) => {
  // Park the pointer off the app so no hover state is frozen in.
  await page.mouse.move(1439, 719);
  await sleep(250);
  await saveBeat(page, out, name);
  await page.screenshot({ path: NodePath.join(out, "shots", `${name}.png`) });
  console.log(`beat ${name} at ${((Date.now() - started) / 1000).toFixed(1)}s`);
};

try {
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.goto(`chrome-extension://${EXTENSION_ID}/home.html?host=panel`);
  const composer = page.getByRole("textbox").first();
  await composer.waitFor({ timeout: 120_000 });
  await beat("ask-empty");

  await composer.click();
  await composer.pressSequentially(
    "Tell me when the Arc floor lamp is back in stock at Lamplight and it is under $200",
    { delay: 10 },
  );
  await beat("ask-typed");
  await composer.press("Enter");

  await page.waitForURL((url) => url.pathname === "/chat.html", { timeout: 120_000 });
  await waitFor(
    () =>
      page
        .locator("text=/watching|watcher|check every|routine/i")
        .first()
        .waitFor({ timeout: 5_000 }),
    120_000,
  );
  await beat("working");
  await waitFor(
    () =>
      page
        .locator("text=/watching|I will tell you|alert you|created/i")
        .last()
        .waitFor({ timeout: 5_000 }),
    240_000,
  );
  await sleep(900);
  await beat("answered");

  // The same routine in Manage, so a second feature beat is a real page, not a mock.
  const manage = await page.context().newPage();
  await manage.setViewportSize({ width: 1440, height: 720 });
  await manage.goto(`chrome-extension://${EXTENSION_ID}/home.html#watches`);
  await waitFor(
    () => manage.getByText("Arc floor lamp", { exact: false }).first().waitFor({ timeout: 5_000 }),
    60_000,
  );
  await manage.mouse.move(1439, 719);
  await sleep(300);
  await saveBeat(manage, out, "watches");
  await manage.screenshot({ path: NodePath.join(out, "shots", "watches.png") });
  console.log("beat watches");
} catch (error) {
  await page.screenshot({ path: NodePath.join(out, "shots", "failure.png") });
  throw error;
} finally {
  await browser.close();
}
