// The pure parts: matching, userscript and userstyle headers, CSS, network rules, diffs, reviews,
// bundles, model answers and health.
import assert from "node:assert/strict";
import test from "node:test";
import { zipSync } from "fflate";
import {
  authorMessages,
  boostCss,
  boostFromSource,
  boostMatches,
  chromePatterns,
  planScriptIds,
  compareVersions,
  cssSelectors,
  diffLines,
  extractJson,
  fromZip,
  globToRegex,
  lookCss,
  mayConnect,
  nextHealth,
  networkRules,
  normalizeBoost,
  boostFingerprint,
  pageKey,
  parseAuthorAnswer,
  parseBundle,
  parseShareCode,
  parseUserScript,
  parseUserStyle,
  reviewBoost,
  ruleMatches,
  ruleRegexSource,
  sectionsCss,
  shareCode,
  styleSections,
  toBundle,
  toZip,
  unifiedDiff,
  selectorProblem,
  selectorWarnings,
  siteRuleProblem,
  siteRuleWarnings,
  matchPatternProblem,
  Applier,
} from "../build-test/lib.mjs";
import { startSite } from "./fixture-site.mjs";

test("site rules match the URLs they should", () => {
  assert.ok(ruleMatches({ type: "domain", value: "example.com" }, "https://www.example.com/a"));
  assert.ok(ruleMatches({ type: "domain", value: "www.example.com" }, "https://example.com/"));
  assert.ok(!ruleMatches({ type: "domain", value: "example.com" }, "https://notexample.com/"));
  assert.ok(
    ruleMatches(
      { type: "match", value: "*://*.example.com/news/*" },
      "http://m.example.com:8080/news/1",
    ),
  );
  assert.ok(!ruleMatches({ type: "match", value: "https://example.com/*" }, "http://example.com/"));
  assert.ok(
    ruleMatches(
      { type: "glob", value: "https://shop.example.tld/*" },
      "https://shop.example.co.uk/p",
    ),
  );
  assert.ok(
    ruleMatches({ type: "glob", value: "/^https:\\/\\/a\\.test\\/x\\d+$/" }, "https://a.test/x12"),
  );
  assert.ok(ruleMatches({ type: "prefix", value: "https://a.test/docs" }, "https://a.test/docs/1"));
  assert.ok(ruleMatches({ type: "regex", value: "https://a\\.test/\\d+" }, "https://a.test/42"));
  assert.ok(
    boostMatches(
      { sites: [{ type: "all" }], excludes: [{ type: "domain", value: "bank.test" }] },
      "https://news.test/",
    ),
  );
  assert.ok(
    !boostMatches(
      { sites: [{ type: "all" }], excludes: [{ type: "domain", value: "bank.test" }] },
      "https://my.bank.test/",
    ),
  );
});

test("only a script whose own rules match the page counts as running there", () => {
  const boost = (id, js, sites) => ({ id, name: id, js, sites, enabled: true });
  const plan = {
    boosts: [
      boost("badge", "console.log(1)", [{ type: "match", value: "http://127.0.0.1:8790/x3/*" }]),
      boost("style-only", undefined, [{ type: "all" }]),
      boost("off-here", "console.log(2)", [{ type: "all" }]),
      boost("switched-off", "", [{ type: "all" }]),
    ],
    active: ["badge", "style-only"],
    siteDisabled: false,
    paused: false,
  };
  // The x3 badge boost is registered for the whole host, but its own rule never matches /m15/.
  assert.deepEqual(planScriptIds(plan), ["sb-badge"]);
  assert.deepEqual(planScriptIds({ ...plan, siteDisabled: true }), []);
  assert.deepEqual(planScriptIds({ ...plan, paused: true }), []);
});

test("in-page checks agree with the matcher, and registration patterns cover them", () => {
  const rules = [
    { type: "domain", value: "example.com" },
    { type: "match", value: "https://*.example.org/a/*" },
    { type: "glob", value: "*://*.example.net/*" },
    { type: "prefix", value: "https://x.test/p?q=1" },
  ];
  const urls = [
    "https://example.com/",
    "https://sub.example.com:444/x",
    "https://a.example.org/a/b",
    "https://a.example.org/b",
    "http://www.example.net/z",
    "https://x.test/p?q=1&r=2",
    "https://other.test/",
  ];
  for (const rule of rules)
    for (const url of urls)
      assert.equal(
        new RegExp(ruleRegexSource(rule), "i").test(url),
        ruleMatches(rule, url),
        `${rule.type} ${rule.value} on ${url}`,
      );
  assert.deepEqual(chromePatterns([{ type: "domain", value: "example.com" }]), [
    "*://example.com/*",
    "*://*.example.com/*",
  ]);
  assert.deepEqual(chromePatterns([{ type: "glob", value: "*.tld/*" }]), ["<all_urls>"]);
  assert.ok(globToRegex("https://a.test/*").test("https://a.test/anything?at=all"));
});

const SCRIPT = `// ==UserScript==
// @name         Demo
// @name:fr      Démo
// @namespace    https://demo.test
// @version      2.10.1
// @description  Does things
// @author       Someone
// @match        https://a.test/*
// @include      /^https:\\/\\/b\\.test\\//
// @exclude      https://a.test/private/*
// @exclude-match https://a.test/admin/*
// @require      https://cdn.test/lib.js#sha256=abc
// @resource     logo https://cdn.test/logo.png
// @connect      api.test
// @connect      self
// @grant        GM_xmlhttpRequest
// @grant        GM.getValue
// @run-at       document-start
// @noframes
// @inject-into  content
// @tag          productivity, shopping
// @antifeature  ads Shows a banner
// @updateURL    https://demo.test/demo.meta.js
// @downloadURL  https://demo.test/demo.user.js
// ==/UserScript==
console.log(1);`;

test("userscript headers: every key, and a boost from them", () => {
  const meta = parseUserScript(SCRIPT);
  assert.equal(meta.name, "Demo");
  assert.equal(meta.version, "2.10.1");
  assert.deepEqual(meta.match, ["https://a.test/*"]);
  assert.deepEqual(meta.include, ["/^https:\\/\\/b\\.test\\//"]);
  assert.deepEqual(meta.exclude, ["https://a.test/private/*"]);
  assert.deepEqual(meta.excludeMatch, ["https://a.test/admin/*"]);
  assert.deepEqual(meta.resource, [{ name: "logo", url: "https://cdn.test/logo.png" }]);
  assert.deepEqual(meta.connect, ["api.test", "self"]);
  assert.equal(meta.runAt, "document-start");
  assert.equal(meta.noframes, true);
  assert.equal(meta.injectInto, "content");
  assert.deepEqual(meta.tags, ["productivity", "shopping"]);
  assert.equal(meta.downloadURL, "https://demo.test/demo.user.js");
  const boost = boostFromSource(SCRIPT, "x");
  assert.equal(boost.kind, "userscript");
  assert.equal(boost.jsWorld, "isolated");
  assert.equal(boost.allFrames, false);
  assert.ok(boostMatches(boost, "https://a.test/page"));
  assert.ok(boostMatches(boost, "https://b.test/page"));
  assert.ok(!boostMatches(boost, "https://a.test/private/1"));
  assert.ok(!boostMatches(boost, "https://a.test/admin/1"));
  assert.ok(compareVersions("2.10.1", "2.9") > 0);
  assert.ok(compareVersions("1.0", "1.0.0") === 0);
  assert.throws(() => parseUserScript("console.log(1)"), /No ==UserScript== header/);
});

const STYLE = `/* ==UserStyle==
@name         Dark demo
@namespace    demo
@version      1.0.0
@preprocessor default
@var color bg "Background" #101010
@var checkbox rounded "Rounded corners" 1
@var select size "Size" {
  small "Small" <<<EOT 12px EOT;
  big "Big*" <<<EOT 18px EOT;
}
@var range gap "Gap" [8, 0, 20, 2, "px"]
==/UserStyle== */
@-moz-document domain("a.test"), url-prefix("https://b.test/docs") {
  body { background: var(--bg); font-size: var(--size); }
}
@-moz-document regexp("https://c\\\\.test/.*") {
  p { margin: var(--gap); }
}
html { scrollbar-width: thin; }`;

test("userstyles: variables, sections and their CSS", () => {
  const meta = parseUserStyle(STYLE);
  assert.deepEqual(
    meta.vars.map((v) => [v.name, v.type, v.default]),
    [
      ["bg", "color", "#101010"],
      ["rounded", "checkbox", "1"],
      ["size", "select", "big"],
      ["gap", "range", "8"],
    ],
  );
  const sections = styleSections(STYLE);
  assert.equal(sections.length, 3);
  assert.deepEqual(sections[0].sites, [{ type: "all" }]);
  assert.deepEqual(
    sections[1].sites.map((s) => s.type),
    ["domain", "prefix"],
  );
  const boost = boostFromSource(STYLE, "s");
  const css = sectionsCss(boost, "https://a.test/");
  assert.match(css, /--bg: #101010;/);
  assert.match(css, /--size: 18px;/);
  assert.match(css, /--gap: 8px;/);
  assert.match(css, /scrollbar-width/);
  assert.doesNotMatch(css, /margin/, "a section for another site is left out");
  assert.match(
    sectionsCss({ ...boost, varValues: { size: "small" } }, "https://b.test/docs/1"),
    /--size: 12px;/,
  );
  assert.match(sectionsCss(boost, "https://c.test/x"), /margin/);
});

test("look settings, zaps and selectors in CSS", () => {
  const css = lookCss({
    dark: true,
    brightness: 90,
    font: "Georgia",
    maxWidth: 700,
    hideImages: true,
  });
  assert.match(css, /filter: invert\(0\.92\) hue-rotate\(180deg\) brightness\(90%\)/);
  assert.match(css, /font-family: Georgia/);
  assert.match(css, /max-width: 700px/);
  assert.equal(lookCss({}), "");
  const all = boostCss(
    {
      css: "a { color: red }",
      zaps: [{ selector: ".ad" }, { selector: ".card", contains: "Promoted" }],
      sites: [],
    },
    "https://a.test/",
  );
  assert.match(all, /\.ad \{ display: none !important; \}/);
  assert.doesNotMatch(all, /\.card/, "text zaps run in script");
  assert.deepEqual(
    cssSelectors(
      "/* x */ .a, .b:hover { x: 1 } @media (max-width: 1px) { .c::before { y: 2 } } @keyframes k { from { a: 1 } to { a: 2 } }",
    ),
    [".a", ".c"],
  );
});

test("network rules are scoped to the boost's sites", () => {
  const rules = networkRules(
    {
      sites: [{ type: "domain", value: "news.test" }],
      network: [
        { action: "block", domains: ["ads.test"] },
        {
          action: "headers",
          requestHeaders: [{ name: "Accept-Language", value: "hi-IN" }, { name: "X-Remove" }],
        },
        { action: "redirect", regex: "^https://old\\.test/(.*)", redirect: "https://new.test/\\1" },
      ],
    },
    10,
  );
  assert.deepEqual(rules[0], {
    id: 10,
    priority: 2,
    action: { type: "block" },
    condition: { requestDomains: ["ads.test"], initiatorDomains: ["news.test"] },
  });
  assert.deepEqual(rules[1].action.requestHeaders, [
    { header: "Accept-Language", operation: "set", value: "hi-IN" },
    { header: "X-Remove", operation: "remove" },
  ]);
  assert.deepEqual(rules[1].condition.requestDomains, ["news.test"]);
  assert.ok(rules[1].condition.resourceTypes.includes("main_frame"));
  assert.deepEqual(rules[2].action.redirect, { regexSubstitution: "https://new.test/\\1" });
});

test("diffs show what changed", () => {
  assert.deepEqual(diffLines("a\nb\nc", "a\nc\nd"), [
    { kind: " ", text: "a" },
    { kind: "-", text: "b" },
    { kind: " ", text: "c" },
    { kind: "+", text: "d" },
  ]);
  assert.equal(unifiedDiff("1\n2\n3\n4\n5\n6\n7", "1\n2\n3\n4\n5\n6\nX", 1), "…\n  6\n- 7\n+ X");
});

test("reviews flag what a boost can do", () => {
  assert.equal(
    reviewBoost({ sites: [{ type: "domain", value: "a.test" }], css: "a{}" }).level,
    "low",
  );
  const script = boostFromSource(SCRIPT, "x");
  const review = reviewBoost(script);
  assert.equal(review.level, "high");
  assert.ok(review.warnings.includes("Can send requests, with your logins, to: api.test, self"));
  assert.ok(review.warnings.some((w) => /shows ads/.test(w)));
  assert.match(review.lines.join("\n"), /Loads code from: https:\/\/cdn\.test\/lib\.js/);
});

test("bundles, share codes and ZIPs round-trip", () => {
  const boost = normalizeBoost({
    name: "Mine",
    sites: ["a.test", "https://b.test/*"],
    css: "x{}",
    chat: [{ role: "user", text: "secret plans" }],
  });
  assert.deepEqual(boost.sites, [
    { type: "domain", value: "a.test" },
    { type: "match", value: "https://b.test/*" },
  ]);
  const code = shareCode([boost]);
  const back = parseShareCode(code).boosts[0];
  assert.equal(back.css, "x{}");
  assert.equal(back.chat, undefined, "conversations are not shared");
  const script = boostFromSource(SCRIPT, "s");
  const zipped = fromZip(toZip(toBundle([boost, script])));
  assert.deepEqual(
    zipped.boosts.map((b) => b.name),
    ["Mine", "Demo"],
  );
  assert.equal(parseBundle(SCRIPT).boosts[0].kind, "userscript");
  const loose = fromZip(looseZip([script]));
  assert.equal(loose.boosts[0].meta.name, "Demo", "a ZIP of plain .user.js files imports too");
});

/** A ZIP someone made by hand: just the scripts, no index file. */
function looseZip(boosts) {
  return zipSync(
    Object.fromEntries(
      boosts.map((b) => [`${b.name}.user.js`, new TextEncoder().encode(b.source)]),
    ),
  );
}

test("the model's answer becomes a boost, keeping the one being changed", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": "}"}\n```\nDone'), { a: "}" });
  assert.deepEqual(extractJson('{"reply": "x", "boost": {"name": "{}"}} trailing'), {
    reply: "x",
    boost: { name: "{}" },
  });
  assert.throws(() => extractJson("no json here"), /did not answer with JSON/);
  const current = normalizeBoost({
    id: "keep-me",
    name: "Old",
    sites: ["a.test"],
    css: "a{}",
    zaps: [{ selector: ".x" }],
    created: 5,
    tags: ["t"],
  });
  const page = { url: "https://a.test/p", title: "P", outline: "body" };
  const answer =
    '```json\n{"reply": "Swapped the style for a zap", "boost": {"name": "New", "zaps": [{"selector": ".y"}]}}\n```';
  const result = parseAuthorAnswer(
    answer,
    { request: "change it", page, current, history: [] },
    { type: "domain", value: "a.test" },
  );
  assert.equal(result.boost.id, "keep-me");
  assert.equal(result.boost.created, 5);
  assert.deepEqual(result.boost.tags, ["t"]);
  assert.equal(result.boost.css, undefined, "parts the model dropped are removed");
  assert.deepEqual(result.boost.zaps, [{ selector: ".y" }]);
  assert.deepEqual(result.boost.sites, current.sites);
  assert.equal(result.boost.chat.length, 2);
  const messages = authorMessages({
    request: "hide ads",
    page: { ...page, picked: { selectors: [".ad"], html: "<div class=ad>", ancestors: ["main"] } },
    history: [
      { role: "user", text: "hi" },
      { role: "assistant", text: "hello" },
    ],
  });
  assert.equal(messages.length, 3);
  assert.match(messages[2].content, /pointed at this element[\s\S]*\.ad[\s\S]*Request: hide ads/);
});

test("health: a selector that matched before and stops counts as broken after two visits", () => {
  const visit = (url, count, errors = []) => ({
    url,
    source: "page",
    at: 1,
    selectors: [{ selector: ".side", count }],
    actionsRun: 0,
    errors,
  });
  let health = { status: "unknown", misses: 0 };
  health = nextHealth(health, visit("https://a.test/p/1", 1));
  assert.equal(health.status, "ok");
  health = nextHealth(health, visit("https://a.test/", 0));
  assert.equal(health.status, "ok", "a different kind of page never had it");
  health = nextHealth(health, visit("https://a.test/p/2", 0));
  assert.equal(health.status, "ok", "one miss is not enough");
  health = nextHealth(health, visit("https://a.test/p/3", 0));
  assert.equal(health.status, "broken");
  assert.deepEqual(health.broken, [".side"]);
  assert.equal(health.lastGood.url, "https://a.test/p/1");
  assert.equal(nextHealth(health, visit("https://a.test/p/4", 2)).status, "ok");
  assert.equal(
    pageKey("https://a.test/p/123/reviews", "page"),
    pageKey("https://a.test/p/987/reviews", "page"),
  );
});

test("scripts reach only the hosts they declare", () => {
  assert.ok(mayConnect("https://api.test/x", "https://a.test/", ["api.test"]));
  assert.ok(mayConnect("https://v2.api.test/x", "https://a.test/", ["api.test"]));
  assert.ok(mayConnect("https://a.test/data", "https://a.test/", []), "its own site");
  assert.ok(!mayConnect("https://evil.test/", "https://a.test/", ["api.test"]));
  assert.ok(mayConnect("https://evil.test/", "https://a.test/", ["*"]));
  assert.ok(mayConnect("http://127.0.0.1:9/", "https://a.test/", ["localhost"]));
  assert.ok(
    mayConnect("https://anything.test/", "https://a.test/", undefined),
    "boosts can reach any site",
  );
});

test("the scripted model answers a CORS preflight", async () => {
  const site = await startSite();
  try {
    const reply = await fetch(`${site.origin}/model/v1/chat/completions`, {
      method: "OPTIONS",
      headers: {
        origin: "chrome-extension://kcfodpkdfapojnbhkgdlpkikipneejpf",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    assert.equal(reply.status, 204);
    assert.equal(reply.headers.get("access-control-allow-origin"), "*");
    assert.match(reply.headers.get("access-control-allow-methods"), /POST/);
  } finally {
    await site.close();
  }
});

test("widgets mount in a closed shadow root, follow re-renders and unmount without residue", async () => {
  const { parseHTML } = await import("linkedom");
  const { Widgets, WIDGET_ATTRIBUTE } = await import("../build-test/lib.mjs");
  const { document } = parseHTML(
    "<html><body><h1 class=t>A</h1><li class=r></li><li class=r></li></body></html>",
  );
  const before = document.body.innerHTML;
  const widgets = new Widgets(document, "b1", [
    { kind: "pill", text: "Copy <b>x</b>", selector: ".t", action: { do: "copy", text: "x" } },
    { kind: "badge", text: "Rows", count: ".r", corner: "top-right" },
  ]);
  widgets.update();
  assert.equal(widgets.count(), 2);
  assert.equal(document.querySelectorAll(`[${WIDGET_ATTRIBUTE}="b1"]`).length, 2);
  assert.equal(
    document.querySelector(".t").nextElementSibling.getAttribute(WIDGET_ATTRIBUTE),
    "b1",
  );
  assert.doesNotMatch(document.body.innerHTML, /<b>x<\/b>/, "text never becomes markup");
  widgets.update();
  assert.equal(widgets.count(), 2, "updating again mounts nothing twice");
  const h1 = document.createElement("h1");
  h1.className = "t";
  document.body.append(h1);
  widgets.update();
  assert.equal(widgets.count(), 3, "a re-rendered anchor gets its widget back");
  widgets.unmount();
  assert.equal(widgets.count(), 0);
  h1.remove();
  assert.equal(document.body.innerHTML, before, "unmount leaves zero DOM residue");
});

/** A linkedom page wired up as the globals the content script reads, so Applier can run
 * in Node: observer callbacks are captured and fired by hand, one delivery at a time. */
async function fakeBoostPage(html) {
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  const keys = ["document", "location", "MutationObserver", "requestAnimationFrame", "CSS"];
  const previous = Object.fromEntries(
    keys.map((key) => [
      key,
      Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined,
    ]),
  );
  const observers = [];
  globalThis.document = document;
  globalThis.location = { href: "http://localhost/" };
  globalThis.CSS = { escape: (value) => value };
  globalThis.requestAnimationFrame = (callback) => callback();
  globalThis.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  };
  const restore = () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete globalThis[key];
      else globalThis[key] = previous[key];
    }
  };
  return { document, observers, restore };
}

function countHeadAppends(head) {
  const counter = { count: 0 };
  for (const method of ["append", "appendChild", "insertBefore", "prepend"]) {
    const original = head[method].bind(head);
    head[method] = (...args) => {
      counter.count++;
      return original(...args);
    };
  }
  return counter;
}

const fakeBoost = (id, extra = {}) => ({
  id,
  name: id,
  kind: "boost",
  enabled: true,
  sites: [{ type: "all" }],
  order: 0,
  tags: [],
  created: 0,
  updated: 0,
  ...extra,
});

test("two css boosts keep one style order and repeat passes mutate nothing", async () => {
  const { document, observers, restore } = await fakeBoostPage(
    "<html><head><title>t</title></head><body><h1>x</h1></body></html>",
  );
  try {
    const applier = new Applier(async () => undefined);
    const a = fakeBoost("css-a", {
      css: "body { outline: 6px solid rgb(255, 0, 0) !important; }",
    });
    const b = fakeBoost("css-b", {
      css: "body { outline: 6px solid rgb(0, 0, 255) !important; }",
    });
    const styles = () => [...document.head.querySelectorAll("style[data-site-boosts]")];
    const order = () => styles().map((style) => style.getAttribute("data-site-boosts"));
    applier.set([a, b]);
    assert.deepEqual(order(), ["css-a", "css-b"], "the later boost's style comes last");
    assert.match(styles()[0].textContent, /rgb\(255, 0, 0\)/);
    assert.match(styles()[1].textContent, /rgb\(0, 0, 255\)/);

    const counter = countHeadAppends(document.head);
    applier.set([a, b]);
    assert.equal(counter.count, 0, "applying the same set again appends nothing");
    assert.equal(observers.length, 1);
    for (let round = 0; round < 5; round++) observers[0].callback([]);
    assert.equal(counter.count, 0, "observer rounds append no styles, so they settle");
    assert.deepEqual(order(), ["css-a", "css-b"]);
  } finally {
    restore();
  }
});

test("switching a boost off puts elements its remove action took out back", async () => {
  const { document, restore } = await fakeBoostPage(
    "<html><head><title>t</title></head><body><h1>x</h1><p id=spacer>s</p><p>after</p></body></html>",
  );
  try {
    const applier = new Applier(async () => undefined);
    applier.set([fakeBoost("rm", { actions: [{ do: "remove", selector: "#spacer" }] })]);
    assert.equal(document.querySelector("#spacer"), null, "the remove action took it out");
    applier.set([]);
    const restored = document.querySelector("#spacer");
    assert.ok(restored, "switching the boost off restored it");
    assert.equal(restored.nextElementSibling?.textContent, "after", "back between its neighbours");
  } finally {
    restore();
  }
});

test("save-time checks: site rules that can never match and selectors that do not parse", () => {
  for (const rule of [
    { type: "domain", value: "example.com" },
    { type: "domain", value: "localhost" },
    { type: "match", value: "https://*.example.org/a/*" },
    { type: "match", value: "http://localhost:8080/*" },
    { type: "glob", value: "http://localhost:*/spa/deep*" },
    { type: "prefix", value: "https://x.test/p" },
    { type: "regex", value: "^https://a\\.test/" },
    { type: "all" },
  ])
    assert.equal(siteRuleProblem(rule), undefined, JSON.stringify(rule));
  assert.match(siteRuleProblem({ type: "match", value: "htps://local host" }), /scheme/);
  assert.match(matchPatternProblem("https://local host/*"), /host name/);
  assert.match(matchPatternProblem("example.com"), /scheme and a host/);
  assert.match(siteRuleProblem({ type: "domain", value: "local host" }), /host name/);
  assert.match(siteRuleProblem({ type: "regex", value: "(" }), /./);
  assert.match(siteRuleProblem({ type: "prefix", value: "x.test/p" }), /full URL/);
  const warned = siteRuleWarnings({ sites: [{ type: "match", value: "htps://local host" }] });
  assert.equal(warned[0].code, "BAD_SITE_RULE");

  for (const selector of [
    "div",
    "a[href^='x']",
    "ul > li:nth-child(2n+1)",
    "x-y::part(a), .b ~ .c",
    '[data-a="]"]',
  ])
    assert.equal(selectorProblem(selector), undefined, selector);
  for (const selector of ["div[[[", "a)", "a[b", "a >", "a,,b", "> a", "'x", "", "a > > b", "[]"])
    assert.ok(selectorProblem(selector), selector);
  const boost = normalizeBoost({
    name: "z",
    sites: ["a.test"],
    zaps: [{ selector: "div[[[" }, { selector: ".ok" }],
  });
  assert.deepEqual(
    selectorWarnings(boost).map((w) => w.code),
    ["BAD_SELECTOR"],
  );
});

test("a retried save of the same boost matches the stored one, a changed one does not", () => {
  const input = { name: "Dark", sites: [{ type: "domain", value: "dev.to" }], css: "body{}" };
  const first = normalizeBoost(input, 1);
  const retry = normalizeBoost(input, 2);
  assert.notEqual(first.id, retry.id);
  assert.equal(boostFingerprint(first), boostFingerprint(retry));
  const changed = normalizeBoost({ ...input, css: "body{color:red}" }, 3);
  assert.notEqual(boostFingerprint(first), boostFingerprint(changed));
});
