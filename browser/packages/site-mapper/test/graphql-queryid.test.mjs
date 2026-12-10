import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  QUERYID_CACHE_TTL_MS,
  QueryIdRefreshFailedError,
  callWithQueryIdRefresh,
  emptyQueryIdCache,
  isQueryId404,
  loadQueryIdCache,
  lookupQueryId,
  recordQueryIds,
  resolveQueryId,
  saveQueryIdCache,
  scrapeQueryIds,
} from "../dist/graphql-queryid.js";

const T0 = Date.parse("2026-12-09T00:00:00.000Z");
const OLD_ID = "oldHomeTimeline1";
const NEW_ID = "newHomeTimeline2";

/** Minified-bundle spellings: JSON pair, single-quoted pair, and the id in a GraphQL path. */
const BUNDLE = [
  `fetch("/i/api/graphql/${NEW_ID}/HomeTimeline",{method:"GET"});`,
  `const a={"queryId":"searchTimeline9","operationName":"SearchTimeline"};`,
  `const b={operationName:'UserByScreenName',queryId:'userByScreenName7'};`,
  `const dup={"queryId":"searchTimeline9","operationName":"SearchTimeline"};`,
  `fetch("/api/users/12345678/settings");`,
].join("\n");

test("scraping finds operationName -> queryId pairs in either order and in GraphQL paths", () => {
  const mappings = scrapeQueryIds([["https://app.example/main.js", BUNDLE]]);
  const byOperation = new Map(mappings.map((m) => [m.operationName, m]));
  assert.equal(byOperation.get("HomeTimeline")?.queryId, NEW_ID);
  assert.equal(byOperation.get("SearchTimeline")?.queryId, "searchTimeline9");
  assert.equal(byOperation.get("UserByScreenName")?.queryId, "userByScreenName7");
  assert.equal(mappings.length, 3, "exact duplicates collapse, non-GraphQL paths do not pair");
  const digest = createHash("sha256").update(BUNDLE).digest("hex");
  assert.equal(byOperation.get("HomeTimeline")?.bundleHash, digest);
  assert.equal(byOperation.get("HomeTimeline")?.source, "https://app.example/main.js");
});

test("recorded cache entries carry scope, source bundle hash and scrape time", () => {
  const mappings = scrapeQueryIds([["https://app.example/main.js", BUNDLE]]);
  const cache = recordQueryIds(emptyQueryIdCache(), mappings, T0);
  const entry = cache.entries.HomeTimeline;
  assert.equal(entry.queryId, NEW_ID);
  assert.equal(entry.source, "https://app.example/main.js");
  assert.match(entry.bundleHash, /^[0-9a-f]{64}$/);
  assert.equal(entry.scrapedAt, new Date(T0).toISOString());
});

test("a cache entry past 24h still answers but is marked stale", () => {
  const cache = recordQueryIds(emptyQueryIdCache(), scrapeQueryIds([["b.js", BUNDLE]]), T0);
  const fresh = lookupQueryId(cache, "HomeTimeline", T0 + 60_000);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.queryId, NEW_ID);
  const stale = lookupQueryId(cache, "HomeTimeline", T0 + QUERYID_CACHE_TTL_MS + 1);
  assert.equal(stale.stale, true);
  assert.equal(stale.queryId, NEW_ID, "stale is marked, not discarded");
  assert.equal(lookupQueryId(cache, "Missing", T0).queryId, undefined);
});

test("an operation scraped to two ids in one pass is ambiguous and skipped", () => {
  const conflict = [
    `{"queryId":"aaaaaaaa1111","operationName":"Feed"}`,
    `{"operationName":"Feed","queryId":"bbbbbbbb2222"}`,
    `{"queryId":"cccccccc3333","operationName":"Other"}`,
  ].join("\n");
  const cache = recordQueryIds(emptyQueryIdCache(), scrapeQueryIds([["b.js", conflict]]), T0);
  assert.equal(cache.entries.Feed, undefined, "never guess between two bundles' ids");
  assert.equal(cache.entries.Other?.queryId, "cccccccc3333");
});

test("the cache persists to disk and a missing file loads empty", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "queryid-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "nested", "queryids.json");
  assert.deepEqual(await loadQueryIdCache(path), { version: 1, entries: {} });
  const cache = recordQueryIds(emptyQueryIdCache(), scrapeQueryIds([["b.js", BUNDLE]]), T0);
  await saveQueryIdCache(path, cache);
  assert.deepEqual(await loadQueryIdCache(path), cache);
});

function notFound(message = "HomeTimeline answered HTTP 404") {
  const error = new Error(message);
  error.status = 404;
  return error;
}

function resolver({ cache, bundles }) {
  const state = { cache, scrapes: 0, saves: 0 };
  return {
    state,
    deps: {
      loadCache: async () => state.cache,
      saveCache: async (next) => {
        state.saves += 1;
        state.cache = next;
      },
      scrapeBundles: async () => {
        state.scrapes += 1;
        return bundles;
      },
      now: () => T0,
    },
  };
}

const seeded = () =>
  recordQueryIds(
    emptyQueryIdCache(),
    [
      {
        operationName: "HomeTimeline",
        queryId: OLD_ID,
        source: "old.js",
        bundleHash: "0".repeat(64),
      },
    ],
    T0 - 1000,
  );

test("an unknown-id 404 rescrapes once and retries once with the fresh id", async () => {
  const { state, deps } = resolver({ cache: seeded(), bundles: [["main.js", BUNDLE]] });
  const tried = [];
  const result = await callWithQueryIdRefresh({
    operationName: "HomeTimeline",
    deps,
    call: async (queryId) => {
      tried.push(queryId);
      if (queryId === OLD_ID) throw notFound();
      return { ok: true, queryId };
    },
  });
  assert.deepEqual(tried, [OLD_ID, NEW_ID]);
  assert.equal(result.queryId, NEW_ID);
  assert.equal(state.scrapes, 1, "exactly one rescrape");
  assert.equal(state.cache.entries.HomeTimeline.queryId, NEW_ID, "the fresh id is cached");
  assert.equal(state.cache.entries.HomeTimeline.source, "main.js");
});

test("a scrape that returns the same id is a typed failure and no retry is sent", async () => {
  const sameBundle = `fetch("/i/api/graphql/${OLD_ID}/HomeTimeline")`;
  const { state, deps } = resolver({ cache: seeded(), bundles: [["main.js", sameBundle]] });
  let calls = 0;
  await assert.rejects(
    callWithQueryIdRefresh({
      operationName: "HomeTimeline",
      deps,
      call: async () => {
        calls += 1;
        throw notFound();
      },
    }),
    (error) => {
      assert.ok(error instanceof QueryIdRefreshFailedError);
      assert.equal(error.code, "GRAPHQL_QUERYID_REFRESH_FAILED");
      assert.equal(error.refreshAttempts, 1);
      assert.equal(error.operationName, "HomeTimeline");
      return true;
    },
  );
  assert.equal(calls, 1, "the refused id is never retried unchanged");
  assert.equal(state.scrapes, 1);
});

test("a second refusal after the refresh is a typed failure, scraped once only", async () => {
  const { state, deps } = resolver({ cache: seeded(), bundles: [["main.js", BUNDLE]] });
  let calls = 0;
  await assert.rejects(
    callWithQueryIdRefresh({
      operationName: "HomeTimeline",
      deps,
      call: async () => {
        calls += 1;
        throw notFound();
      },
    }),
    (error) =>
      error instanceof QueryIdRefreshFailedError && error.code === "GRAPHQL_QUERYID_REFRESH_FAILED",
  );
  assert.equal(calls, 2, "first refusal plus exactly one retry");
  assert.equal(state.scrapes, 1, "never a second scrape in the same call");
});

test("a scrape that fails is a typed failure, not a loop", async () => {
  const { deps } = resolver({ cache: seeded(), bundles: [] });
  deps.scrapeBundles = async () => {
    throw new Error("bundle fetch down");
  };
  let calls = 0;
  await assert.rejects(
    callWithQueryIdRefresh({
      operationName: "HomeTimeline",
      deps,
      call: async () => {
        calls += 1;
        throw notFound();
      },
    }),
    (error) => error instanceof QueryIdRefreshFailedError && /scrape failed/.test(error.message),
  );
  assert.equal(calls, 1);
});

test("non-404 failures pass through untouched and never scrape", async () => {
  const { state, deps } = resolver({ cache: seeded(), bundles: [["main.js", BUNDLE]] });
  const boom = new Error("answered HTTP 500");
  boom.status = 500;
  await assert.rejects(
    callWithQueryIdRefresh({
      operationName: "HomeTimeline",
      deps,
      call: async () => {
        throw boom;
      },
    }),
    (error) => error === boom,
  );
  assert.equal(state.scrapes, 0);
});

test("isQueryId404 recognizes the refusal spellings and nothing broader", () => {
  assert.equal(isQueryId404(notFound()), true);
  assert.equal(isQueryId404({ status: 404 }), true);
  assert.equal(isQueryId404(new Error("op answered HTTP 404: gone")), true);
  assert.equal(isQueryId404(new Error("PersistedQueryNotFound")), true);
  assert.equal(isQueryId404(Object.assign(new Error("nope"), { status: 500 })), false);
  assert.equal(isQueryId404(new Error("answered HTTP 403")), false);
  assert.equal(isQueryId404("HTTP 404"), false);
});

test("resolveQueryId scrapes only when the cache has no entry; stale entries resolve marked", async () => {
  const missing = resolver({ cache: emptyQueryIdCache(), bundles: [["main.js", BUNDLE]] });
  const found = await resolveQueryId("HomeTimeline", missing.deps);
  assert.equal(found.queryId, NEW_ID);
  assert.equal(missing.state.scrapes, 1);

  const staleCache = recordQueryIds({ ...seeded() }, [], T0 - QUERYID_CACHE_TTL_MS - 5000);
  // Re-stamp the seeded entry as old without touching its id.
  staleCache.entries.HomeTimeline = {
    ...staleCache.entries.HomeTimeline,
    scrapedAt: new Date(T0 - QUERYID_CACHE_TTL_MS - 5000).toISOString(),
  };
  const stale = resolver({ cache: staleCache, bundles: [["main.js", BUNDLE]] });
  const resolved = await resolveQueryId("HomeTimeline", stale.deps);
  assert.equal(resolved.queryId, OLD_ID);
  assert.equal(resolved.stale, true);
  assert.equal(stale.state.scrapes, 0, "staleness alone does not rescrape");
});
