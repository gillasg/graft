// Category 2 item 3: browser.read on a challenge wall must not crash on page.url().catch
// (page.url() is a synchronous callable string, never a promise); page.read must not
// auto-scroll into a captcha/wall; page.links(css) must only return matching anchors.
import assert from "node:assert/strict";
import vm from "node:vm";
import test from "node:test";
import { browserContextApi } from "../dist/code-api-context.js";
import { browserDataApi } from "../dist/code-api-data.js";
import { browserPlaywrightApi } from "../dist/code-api-playwright.js";
import { browserReadApi } from "../dist/code-api-read.js";
import { preludeFunction } from "../dist/trusted-page-reads.js";

test("browser.read survives a wall page whose page.url() is undefined", async () => {
  const page = {
    read: async () => ({
      markdown: "Just a moment...\n\nChecking your browser.",
      text: "",
      title: "Just a moment...",
      notes: [],
    }),
    // The real callable-string page.url(): a value, not a promise, and undefined on a wall.
    url: () => undefined,
    title: async () => "Just a moment...",
    close: async () => undefined,
  };
  const context = vm.createContext({
    URL,
    Date,
    Math,
    Promise,
    Error,
    String,
    JSON,
    console,
    browser: { openTab: async () => page },
  });
  vm.runInContext(browserContextApi, context);
  const result = await context.__readUrl("https://wall.test/story", {});
  assert.equal(result.finalUrl, "https://wall.test/story", "falls back to the requested URL");
  assert.match(result.markdown, /Just a moment/);
  assert.equal(result.mode, "rendered");
});

const BATCH = {
  expand: { clicked: [], skipped: [] },
  wait: { settled: true },
  markdown: {
    markdown: "# Shop\n\nA shop page with enough text that no accessibility fallback is needed.",
    partial: false,
    notes: [],
    chars: 76,
  },
  title: "Shop",
  url: "https://shop.test/",
  data: { notes: [], partial: false },
  probe: { rows: 9, scrollers: 2, frames: 0, bodyChars: 76, shadows: [] },
};

test("page.read skips every auto-scroll phase when a captcha is on the page", async () => {
  const peekCalls = [];
  const context = vm.createContext({
    URL,
    Date,
    Math,
    Promise,
    Error,
    String,
    JSON,
    setTimeout,
    clearTimeout,
    __key: () => "tab-1",
    __tabs: new Map([["tab-1", { url: "https://shop.test/" }]]),
    __noteRead: () => undefined,
    __call: () => Promise.resolve(null),
    __shapePageData: async (_base, data) => data,
    __cleanMarkdownLinks: (markdown) => markdown,
    __challenges: async () => [
      { kind: "captcha", provider: "hCaptcha", evidence: "hCaptcha widget" },
    ],
    artifact: async () => null,
  });
  vm.runInContext(browserDataApi, context);
  vm.runInContext(browserReadApi, context);
  const base = {
    peek: async (source) => {
      peekCalls.push(String(source).slice(0, 60));
      return BATCH;
    },
    summary: async () => "",
  };
  const result = await context.__pageRead(base, { tabId: 1 }, { expand: false, frames: false });
  assert.match(String(result.markdown), /A shop page/);
  assert.ok(
    result.notes.some((note) => /auto-scroll skipped: a captcha \(hCaptcha\)/.test(note)),
    JSON.stringify(result.notes),
  );
  assert.equal(result.list, null, "no list is collected by scrolling into the wall");
  assert.equal(result.scrollers, undefined, "no panel scrollers run");
  // Only the one batch read ran: no __listStep / window-scroll peeks followed it.
  assert.equal(peekCalls.length, 1, JSON.stringify(peekCalls));
});

// __readLinks against a stand-in DOM: strict selector filtering, no body fallback leak.
const readLinks = preludeFunction(browserPlaywrightApi, "__readLinks");
function fakeAnchor(href, text, { classes = [], ancestors = [] } = {}) {
  return {
    href,
    innerText: text,
    getAttribute: () => null,
    matches: (selector) => selector === "a.external" && classes.includes("external"),
    closest: (selector) =>
      selector === "body" || (selector === ".card" && ancestors.includes("card")) ? {} : null,
  };
}
const anchors = [
  fakeAnchor("https://x.test/a", "Alpha", { ancestors: ["card"] }),
  fakeAnchor("https://x.test/b", "Beta", { classes: ["external"] }),
  fakeAnchor("https://x.test/c", "Gamma"),
];
function linksOn(selector) {
  const document = {
    querySelector: (sel) => {
      if (sel === "a[") throw new SyntaxError("not a selector");
      return {};
    },
    querySelectorAll: (sel) => (sel === "a[href]" ? anchors : []),
  };
  return new Function("document", "selector", `return (${readLinks})(selector);`)(
    document,
    selector,
  );
}

test("page.links(css) returns only anchors matching the selector", () => {
  assert.deepEqual(
    linksOn(".card").map((l) => l.href),
    ["https://x.test/a"],
  );
  assert.deepEqual(
    linksOn("a.external").map((l) => l.href),
    ["https://x.test/b"],
  );
  assert.deepEqual(
    linksOn("body").map((l) => l.href),
    anchors.map((a) => a.href),
    "the default keeps every anchor",
  );
});

test("page.links(css) with no match returns none, never the whole page", () => {
  assert.deepEqual(linksOn(".missing"), []);
  assert.throws(() => linksOn("a["), /not a selector/);
});
