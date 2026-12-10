import assert from "node:assert/strict";
import test from "node:test";
import {
  RepeatedCursorError,
  detectVirtualizedList,
  drainFeed,
  repairFeedSweep,
  runRecipe,
  validateRecipe,
} from "../dist/index.js";
import { paginate } from "../dist/runtime/paginate.js";

const row = (id) => ({ id: String(id), text: `post ${id}` });
const ids = (items) => items.map((item) => item.id);

/** A cursor feed: undefined -> [1,2] ->(c2) [2,3] ->(c3) [4]. */
function cursorFeed(calls) {
  const pages = {
    undefined: { items: [row(1), row(2)], nextCursor: "c2" },
    c2: { items: [row(2), row(3)], nextCursor: "c3" },
    c3: { items: [row(4)], nextCursor: null },
  };
  return async (request) => {
    calls.push({ ...request });
    return pages[String(request.cursor)];
  };
}

test("a cursor drain dedupes by stable id and checkpoints after every advancing page", async () => {
  const calls = [];
  const checkpoints = [];
  const events = [];
  const result = await drainFeed({
    fetchPage: cursorFeed(calls),
    idOf: (item) => item.id,
    onCheckpoint: (checkpoint) => checkpoints.push(checkpoint),
    onEvent: (event) => events.push(event),
    now: () => Date.parse("2026-12-09T00:00:00Z"),
  });
  assert.deepEqual(ids(result.items), ["1", "2", "3", "4"], "the repeated 2 is kept once");
  assert.equal(result.pages, 3);
  assert.equal(result.stoppedReason, "exhausted");
  assert.deepEqual(
    calls.map((call) => call.cursor),
    [undefined, "c2", "c3"],
  );
  assert.equal(checkpoints.length, 2, "one checkpoint per page that advances");
  assert.equal(checkpoints[0].cursor, "c2");
  assert.deepEqual(checkpoints[0].seenIds, ["1", "2"]);
  assert.deepEqual(result.checkpoint.seenIds, ["1", "2", "3", "4"]);
  assert.equal(result.checkpoint.pages, 3);
  assert.ok(events.some((event) => event.type === "checkpoint"));
  assert.ok(events.some((event) => event.type === "stopped" && event.reason === "exhausted"));
});

test("a checkpoint resumes at its cursor with its seen set", async () => {
  const calls = [];
  const result = await drainFeed({
    fetchPage: cursorFeed(calls),
    idOf: (item) => item.id,
    resume: { cursor: "c2", seenIds: ["1", "2"], pages: 1, updatedAt: "2026-12-09T00:00:00.000Z" },
  });
  assert.deepEqual(ids(result.items), ["3", "4"], "resumed ids are not returned again");
  assert.deepEqual(
    calls.map((call) => call.cursor),
    ["c2", "c3"],
  );
  assert.deepEqual(result.checkpoint.seenIds, ["1", "2", "3", "4"]);
});

test("an offset drain derives the next offset from the page size", async () => {
  const all = [1, 2, 3, 4, 5].map(row);
  const calls = [];
  const result = await drainFeed({
    fetchPage: async (request) => {
      calls.push(request.offset);
      return { items: all.slice(request.offset, request.offset + 2), total: all.length };
    },
    idOf: (item) => item.id,
    mode: "offset",
  });
  assert.deepEqual(ids(result.items), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(calls, [0, 2, 4]);
  assert.equal(result.stoppedReason, "exhausted");
});

test("stop-on-known-id keeps items before the known id and drops the rest of its page", async () => {
  const pages = {
    undefined: { items: [row(5), row(4)], nextCursor: "c2" },
    c2: { items: [row(6), row(3), row(2)], nextCursor: "c3" },
    c3: { items: [row(1)], nextCursor: null },
  };
  const calls = [];
  const result = await drainFeed({
    fetchPage: async (request) => {
      calls.push(request.cursor);
      return pages[String(request.cursor)];
    },
    idOf: (item) => item.id,
    knownIds: ["3", "2", "1"],
  });
  assert.deepEqual(ids(result.items), ["5", "4", "6"]);
  assert.equal(result.stoppedReason, "known-id");
  assert.equal(calls.length, 2, "the drain never fetches past the known boundary");
});

test("a repeated cursor stops with the typed error instead of looping", async () => {
  let calls = 0;
  const events = [];
  await assert.rejects(
    drainFeed({
      fetchPage: async () => {
        calls += 1;
        return { items: [row(calls)], nextCursor: "same" };
      },
      idOf: (item) => item.id,
      onEvent: (event) => events.push(event),
    }),
    (error) => {
      assert.ok(error instanceof RepeatedCursorError);
      assert.equal(error.code, "FEED_DRAIN_REPEATED_CURSOR");
      assert.equal(error.cursor, "same");
      assert.deepEqual(ids(error.items), ["1", "2"], "collected items ride along on the error");
      return true;
    },
  );
  assert.equal(calls, 2, "the same page is never fetched a third time");
  assert.ok(events.some((event) => event.type === "repeated-cursor" && event.cursor === "same"));
});

test("a cursor cycle (a -> b -> a) is caught too", async () => {
  const pages = {
    undefined: { items: [row(1)], nextCursor: "a" },
    a: { items: [row(2)], nextCursor: "b" },
    b: { items: [row(3)], nextCursor: "a" },
  };
  let calls = 0;
  await assert.rejects(
    drainFeed({
      fetchPage: async (request) => {
        calls += 1;
        return pages[String(request.cursor)];
      },
      idOf: (item) => item.id,
    }),
    (error) => error instanceof RepeatedCursorError && error.code === "FEED_DRAIN_REPEATED_CURSOR",
  );
  assert.equal(calls, 3);
});

test("a non-advancing offset is the same typed stop", async () => {
  let calls = 0;
  await assert.rejects(
    drainFeed({
      fetchPage: async (request) => {
        calls += 1;
        return { items: [row(calls)], nextOffset: request.offset, hasMore: true };
      },
      idOf: (item) => item.id,
      mode: "offset",
    }),
    (error) => error instanceof RepeatedCursorError,
  );
  assert.equal(calls, 1);
});

test("maxPages caps an endless feed", async () => {
  let calls = 0;
  const result = await drainFeed({
    fetchPage: async () => {
      calls += 1;
      return { items: [row(calls)], nextCursor: `c${calls}` };
    },
    idOf: (item) => item.id,
    maxPages: 2,
  });
  assert.equal(result.stoppedReason, "max-pages");
  assert.equal(calls, 2);
  assert.deepEqual(ids(result.items), ["1", "2"]);
});

test("the repair sweep re-scans a gap and fills only what was missed", async () => {
  let c2Calls = 0;
  const fetchPage = async (request) => {
    if (request.cursor === undefined) return { items: [row(1), row(2)], nextCursor: "c2" };
    c2Calls += 1;
    // First pass the c2 page lost post 3; on the re-scan it is there again.
    return c2Calls === 1
      ? { items: [row(4), row(5)], nextCursor: null }
      : { items: [row(3), row(4)], nextCursor: null };
  };
  const result = await drainFeed({
    fetchPage,
    idOf: (item) => item.id,
    repair: [{ cursor: "c2", untilId: "4" }],
  });
  assert.deepEqual(ids(result.repairedItems), ["3"]);
  assert.deepEqual(ids(result.items), ["1", "2", "4", "5", "3"]);
  assert.equal(result.repairPages, 1);
  assert.deepEqual(result.checkpoint.seenIds, ["1", "2", "4", "5", "3"]);
});

test("repairFeedSweep standalone stops at its untilId and skips already-seen ids", async () => {
  const pages = {
    undefined: { items: [row(1), row(2)], nextCursor: "c2" },
    c2: { items: [row(3), row(4)], nextCursor: null },
  };
  const result = await repairFeedSweep({
    fetchPage: async (request) => pages[String(request.cursor)],
    idOf: (item) => item.id,
    gap: { untilId: "4" },
    alreadySeen: ["1"],
  });
  assert.deepEqual(ids(result.items), ["2", "3"]);
  assert.equal(result.stoppedReason, "known-id");
});

/** A windowed-list introspection, as a page-side snapshot of a virtualized feed would report. */
const VIRTUALIZED = {
  containers: [
    {
      selector: ".feed",
      scrollHeight: 12000,
      clientHeight: 600,
      overflowY: "auto",
      role: "feed",
      childCount: 12,
    },
  ],
  rows: Array.from({ length: 12 }, (_, i) => ({ id: `id-${i}`, nodeId: `n${i}`, height: 100 })),
  intersectionObserver: true,
};

test("virtualized-list detection sees a windowed scroll container", () => {
  const found = detectVirtualizedList(VIRTUALIZED);
  assert.equal(found.virtualized, true);
  assert.ok(found.reasons.includes("partial-window"));
  assert.ok(found.reasons.includes("scroll-container"));
  assert.equal(found.estimatedTotalRows, 120);
  assert.equal(found.renderedRows, 12);
});

test("a tall list that renders every row is not virtualized", () => {
  const found = detectVirtualizedList({
    containers: [{ scrollHeight: 1280, clientHeight: 600, overflowY: "auto", childCount: 12 }],
    rows: Array.from({ length: 12 }, (_, i) => ({ id: `id-${i}`, height: 100 })),
  });
  assert.equal(found.virtualized, false);
  assert.equal(found.estimatedTotalRows, 13);
});

test("row recycling across snapshots is virtualization evidence on its own", () => {
  const at = (id) => ({
    containers: [{ scrollHeight: 900, clientHeight: 600, overflowY: "auto" }],
    rows: [{ id, nodeId: "row-0" }],
  });
  const found = detectVirtualizedList([at("a"), at("b")]);
  assert.equal(found.virtualized, true);
  assert.deepEqual(found.recycledNodeIds, ["row-0"]);
  assert.ok(found.reasons.includes("recycled-rows"));
});

test("the mapped-operation paginator throws the typed stop on a repeated cursor", async () => {
  const operation = {
    id: "feed-op",
    origin: "https://feed.example",
    params: [],
    pagination: { style: "cursor", param: "cursor", nextPointer: "/next", itemsPointer: "/items" },
  };
  let calls = 0;
  const caller = {
    request: async () => {
      calls += 1;
      return { status: 200, json: { items: [row(calls)], next: "stuck" } };
    },
  };
  const seen = [];
  await assert.rejects(
    async () => {
      for await (const item of paginate(caller, operation, {}, { maxItems: 50 })) seen.push(item);
    },
    (error) => error instanceof RepeatedCursorError && error.code === "FEED_DRAIN_REPEATED_CURSOR",
  );
  assert.deepEqual(ids(seen), ["1", "2"], "pages before the repeat were yielded");
  assert.equal(calls, 2);
});

test("a recipe API strategy stops on a repeated cursor and says so in its attempts", async () => {
  let calls = 0;
  const definition = validateRecipe({
    name: "stuck-feed",
    site: "example.com",
    strategies: [
      {
        kind: "api",
        operation: "List",
        pagination: { param: "after", next: "/next", items: "/rows" },
      },
    ],
    key: "id",
  });
  await assert.rejects(
    runRecipe({
      site: "example.com",
      trackHealth: false,
      recipe: definition,
      host: {
        call: async () => {
          calls += 1;
          return { rows: [row(calls)], next: "same" };
        },
      },
    }),
    (error) => {
      assert.match(error.message, /FEED_DRAIN_REPEATED_CURSOR/);
      assert.match(error.attempts[0].error, /FEED_DRAIN_REPEATED_CURSOR/);
      return true;
    },
  );
  assert.equal(calls, 2);
});
