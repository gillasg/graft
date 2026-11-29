import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WaitingOnYou } from "../dist/side-panel-waiting.js";

const noop = () => undefined;

test("nothing waiting draws nothing", () => {
  assert.equal(
    renderToStaticMarkup(createElement(WaitingOnYou, { waiting: [], onOpen: noop, onDone: noop })),
    "",
  );
});

test("each waiting hand-off shows what it asks, the site, its age, Open and Done", () => {
  const html = renderToStaticMarkup(
    createElement(WaitingOnYou, {
      waiting: [
        { tabId: 4, message: "Please sign in", site: "github.com", startedAt: 0, kind: "auth" },
      ],
      now: 5 * 60_000,
      onOpen: noop,
      onDone: noop,
    }),
  );
  assert.match(html, /Waiting on you/);
  assert.match(html, /Please sign in/);
  assert.match(html, /github\.com · 5m/);
  assert.match(html, /data-tab-id="4"/);
  assert.match(html, />Open</);
  assert.match(html, />Done</);
});
