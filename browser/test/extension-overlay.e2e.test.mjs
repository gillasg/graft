// Real Chrome, no password-manager extension: a fixture page whose suggestions sit in a closed
// shadow root over a field. The protocol pierce + box-model click must fill the field; a plain
// page must fail with NO_OVERLAY_PRESENT and never click anything.
// Run alone, from browser/: node --test test/extension-overlay.e2e.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { missingChrome, readLine, startBridgeChrome } from "./helpers/bridge-chrome.mjs";

const fixture = readFileSync(
  new URL("../packages/engine/test/fixtures/extension-overlay.html", import.meta.url),
  "utf8",
);
const plain = '<!doctype html><title>Plain</title><input id="email" type="email">';

test(
  "a closed-shadow suggestion is clicked at its coordinates and fills the field",
  { skip: missingChrome() },
  async () => {
    const site = createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(request.url === "/plain" ? plain : fixture);
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${site.address().port}`;
    const { repl, stop } = await startBridgeChrome("extension-overlay");
    try {
      const result = await repl(cell(base));
      const out = `${result.stdout}\n${result.stderr}`;
      assert.match(out, /no overlay: NO_OVERLAY_PRESENT/, out);
      const filled = readLine(out, "CLICKED");
      assert.equal(filled?.clicked, true, out);
      assert.equal(filled?.overlay?.type, "closed-shadow", out);
      assert.equal(filled?.fieldFilled, true, out);
      assert.match(out, /AFTER "Work account@example\\.test"/, out);
    } finally {
      site.close();
      await stop();
    }
  },
  180000,
);

function cell(base) {
  return `const page = await browser.openTab(${JSON.stringify(base + "/")});
const result = await browser.clickExtensionOverlay({target: page, text: "Work account"});
console.log("CLICKED " + JSON.stringify(result));
const value = await page.evaluate(() => document.querySelector("#email").value);
console.log("AFTER " + JSON.stringify(value));
const plainPage = await browser.openTab(${JSON.stringify(base + "/plain")});
const miss = await browser.clickExtensionOverlay({target: plainPage, text: "Work account"});
console.log((miss.clicked ? "unexpected click: " : "no overlay: ") + miss.reason);`;
}
