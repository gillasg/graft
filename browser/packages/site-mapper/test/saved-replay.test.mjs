import assert from "node:assert/strict";
import test from "node:test";
import { testSavedDom, testSavedHttp } from "../dist/saved-replay.js";

const URL_ITEMS = "https://shop.example/api/items?q=tea";

function client(fetch) {
  return fetch(URL_ITEMS)
    .then((response) => response.json())
    .then((body) => ({ count: body.items.length, first: body.items[0].title }));
}

const exchange = (overrides = {}) => ({
  id: "r1",
  time: 10,
  method: "GET",
  url: URL_ITEMS,
  status: 200,
  body: JSON.stringify({ items: [{ title: "Green tea" }, { title: "Black tea" }] }),
  ...overrides,
});

test("a whole recorded session replays offline and passes", async () => {
  const result = await testSavedHttp({
    name: "search",
    exchanges: [exchange()],
    expect: { count: 2, first: "Green tea" },
    run: client,
  });
  assert.equal(result.status, "passed");
});

test("values are compared parsed, not as text", async () => {
  const result = await testSavedHttp({
    name: "search",
    exchanges: [exchange()],
    expect: '{ "first": "Green tea",   "count": 2 }',
    run: client,
  });
  assert.equal(result.status, "passed");
});

for (const bodyState of ["truncated", "masked", "pending"]) {
  test(`a ${bodyState} body is not_checked, never passed`, async () => {
    const result = await testSavedHttp({
      name: "search",
      exchanges: [exchange({ bodyState })],
      expect: { count: 2, first: "Green tea" },
      run: client,
    });
    assert.equal(result.status, "not_checked");
    assert.match(result.reason, new RegExp(bodyState));
  });
}

test("a value mismatch fails and names the field", async () => {
  const result = await testSavedHttp({
    name: "search",
    exchanges: [exchange()],
    expect: { count: 2, first: "Oolong" },
    run: client,
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.mismatches, [
    { path: "$.first", expected: "Oolong", actual: "Green tea" },
  ]);
});

test("a request the recording lacks is not_checked, not proof it was never sent", async () => {
  const result = await testSavedHttp({
    name: "search",
    exchanges: [],
    expect: { count: 2, first: "Green tea" },
    run: client,
  });
  assert.equal(result.status, "not_checked");
  assert.match(result.reason, /no recorded exchange/);
});

test("service-worker copies are skipped and bodies are picked by time", async () => {
  const late = JSON.stringify({ items: [{ title: "Late" }] });
  const result = await testSavedHttp({
    name: "search",
    exchanges: [
      exchange({ id: "r3", time: 30, body: late }),
      exchange({ id: "sw", time: 1, fromServiceWorker: true, body: late }),
      exchange({ id: "r1", time: 10 }),
    ],
    expect: { count: 2, first: "Green tea" },
    run: client,
  });
  assert.equal(result.status, "passed");
});

test("a service-worker copy alone is not evidence", async () => {
  const result = await testSavedHttp({
    name: "search",
    exchanges: [exchange({ fromServiceWorker: true })],
    expect: { count: 2, first: "Green tea" },
    run: client,
  });
  assert.equal(result.status, "not_checked");
});

test("the real network is refused during a saved check", async () => {
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    called = true;
    return Promise.reject(new Error("should not reach"));
  };
  try {
    const result = await testSavedHttp({
      name: "leaky",
      exchanges: [exchange()],
      expect: {},
      run: () => globalThis.fetch(URL_ITEMS),
    });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /NETWORK_REFUSED/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(globalThis.fetch, original);
});

const SNAPSHOT = `<ul><li class="item"><h3>Green tea</h3><span class="price">₹120</span></li></ul>`;

function extractor(html) {
  const title = /<h3>([^<]*)<\/h3>/.exec(html)?.[1];
  const price = /class="price">₹(\d+)</.exec(html)?.[1];
  return { title, price: price === undefined ? undefined : Number(price) };
}

test("savedDOM passes when the extractor still reads the snapshot", async () => {
  const result = await testSavedDom({
    name: "item",
    html: SNAPSHOT,
    expect: { title: "Green tea", price: 120 },
    extract: extractor,
  });
  assert.equal(result.status, "passed");
});

test("savedDOM catches a field regression after a layout change", async () => {
  const changed = SNAPSHOT.replace('class="price"', 'class="cost"');
  const result = await testSavedDom({
    name: "item",
    html: changed,
    expect: { title: "Green tea", price: 120 },
    extract: extractor,
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(
    result.mismatches.map((m) => m.path),
    ["$.price"],
  );
});

test("savedDOM with an empty snapshot is not_checked", async () => {
  const result = await testSavedDom({ name: "item", html: " ", expect: {}, extract: extractor });
  assert.equal(result.status, "not_checked");
});

test("an extractor that throws fails", async () => {
  const result = await testSavedDom({
    name: "item",
    html: SNAPSHOT,
    expect: {},
    extract: () => {
      throw new Error("selector missing");
    },
  });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /selector missing/);
});
