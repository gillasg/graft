import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FirstRunSetup, MacLauncherCard, setupChecks } from "../dist/first-run-setup.js";

test("four checks, each telling the person the one next thing", () => {
  const checks = setupChecks({ connected: true, modelCount: 2, missingChromeFlags: [] });
  assert.deepEqual(
    checks.map((check) => check.key),
    ["extension", "daemon", "model", "browser"],
  );
  assert.equal(
    checks.every((check) => check.ready),
    true,
  );
  assert.equal(setupChecks({ connected: false, modelCount: 0 })[1].ready, false);
  assert.match(setupChecks({ connected: true, modelCount: 0 })[2].detail, /Connect a model/);
});

test("only unready checks and history suggestions appear", () => {
  const ready = setupChecks({ connected: true, modelCount: 1 });
  assert.equal(renderToStaticMarkup(createElement(FirstRunSetup, { checks: ready })), "");
  const html = renderToStaticMarkup(
    createElement(FirstRunSetup, {
      checks: setupChecks({ connected: true, modelCount: 0 }),
      suggestions: ["Catch up on github.com"],
      onSuggestion: () => undefined,
    }),
  );
  assert.match(html, /Model/);
  assert.match(html, /Catch up on github.com/);
});

test("the macOS launcher card shows the one command, and only on a Mac", () => {
  assert.equal(renderToStaticMarkup(createElement(MacLauncherCard, { platform: "Linux" })), "");
  const html = renderToStaticMarkup(createElement(MacLauncherCard, { platform: "macOS" }));
  assert.match(html, /graft setup --quiet-bar/);
  assert.match(html, /Copy command/);
});
