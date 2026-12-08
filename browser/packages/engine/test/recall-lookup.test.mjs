import assert from "node:assert/strict";
import test from "node:test";
import { browserContextApi } from "../dist/code-api-context.js";
import { browserRecallApi } from "../dist/code-api-recall.js";

function run(browser, query, options) {
  const fn = new Function(
    "browser",
    "__focusedWindowId",
    "__args",
    `${browserContextApi}; ${browserRecallApi}; return __context(__args[0], __args[1]);`,
  );
  return fn(browser, undefined, [query, options]);
}

const NOW = Date.parse("2026-12-08T00:00:00Z");
const fake = (overrides = {}) => ({
  tabs: async () => [
    { id: 1, graftUi: true, title: "rust chat", url: "chrome-extension://x/chat.html" },
    { id: 2, active: true, title: "Rust book", url: "https://doc.rust-lang.org/book/" },
    { id: 3, title: "Mail", url: "https://mail.example.com/" },
  ],
  history: {
    search: async (text, opts) => [
      { title: "Rust std", url: "https://doc.rust-lang.org/std/", lastVisit: NOW, visits: 4, opts },
    ],
    top: async () => ({ groups: [] }),
  },
  bookmarks: { search: async () => [{ title: "Rust", url: "https://rust-lang.org/", added: NOW }] },
  downloads: {
    list: async () => [
      { filename: "/d/rust.pdf", url: "https://x/rust.pdf", state: "complete", started: NOW - 1 },
      { filename: "/d/old.pdf", url: "https://x/old.pdf", state: "complete", started: NOW - 1e10 },
    ],
  },
  topSites: async () => [
    { title: "Rust", url: "https://rust-lang.org/" },
    { title: "News", url: "https://news.example/" },
  ],
  ...overrides,
});

test("lookup reads every source with no model call and filters by the query", async () => {
  const result = await run(fake(), "rust", { sources: "all", limit: 5 });
  assert.deepEqual(Object.keys(result.results).sort(), [
    "bookmarks",
    "downloads",
    "history",
    "tabs",
    "topSites",
  ]);
  assert.deepEqual(
    result.results.tabs.map((tab) => tab.id),
    [2],
  );
  assert.equal(result.results.topSites.length, 1);
  assert.equal(result.missing, undefined);
});

test("a source without its permission is skipped with a hint; the rest still answer", async () => {
  const denied = async () => {
    throw new Error('PERMISSION_NEEDED: allow "history" for Graft in chrome://extensions');
  };
  const browser = fake({ history: { search: denied, top: denied } });
  const result = await run(browser, "rust", { sources: ["history", "tabs"] });
  assert.deepEqual(Object.keys(result.results), ["tabs"]);
  assert.equal(result.missing[0].source, "history");
  assert.match(result.missing[0].hint, /^Grant it: allow "history"/);
});

test("since drops older downloads and is passed to history; limit caps each source", async () => {
  let seen;
  const browser = fake({
    history: {
      search: async (text, opts) => {
        seen = opts;
        return [1, 2, 3].map((n) => ({ title: "r" + n, url: "https://r/" + n }));
      },
    },
  });
  const since = new Date(NOW - 1000).toISOString();
  const result = await run(browser, "", { sources: ["downloads", "history"], since, limit: 2 });
  assert.deepEqual(
    result.results.downloads.map((d) => d.filename),
    ["/d/rust.pdf"],
  );
  assert.equal(seen.since, NOW - 1000);
  assert.equal(result.results.history.length, 2);
});

test("unknown sources are refused instead of silently ignored", async () => {
  await assert.rejects(run(fake(), "x", { sources: ["cookies"] }), /unknown sources cookies/);
});
