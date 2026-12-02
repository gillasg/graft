import assert from "node:assert/strict";
import test from "node:test";
import { catalogToolsForSite, inferEffect, searchCatalog } from "../dist/index.js";

test("catalog names keep the site and the operation id", () => {
  const taken = new Set();
  const [search, send, ability] = catalogToolsForSite(
    "amazon.in",
    {
      site: "amazon.in",
      operations: [
        { id: "searchProducts", method: "GET", path: "/s", summary: "Search", params: [] },
        {
          id: "sendOrder",
          method: "POST",
          path: "/order",
          summary: "Send the order",
          params: [],
        },
      ],
    },
    [
      {
        name: "searchProducts",
        description: "saved search",
        kind: "read",
        inputs: { properties: {} },
      },
    ],
    taken,
  );
  assert.equal(search.name, "site__amazon_in__searchProducts");
  assert.equal(search.effect, "read");
  assert.equal(search.annotations.readOnlyHint, true);
  assert.equal(search.annotations.destructiveHint, false);
  assert.equal(send.effect, "irreversible");
  assert.equal(send.annotations.destructiveHint, true);
  assert.equal(ability.name, "site__amazon_in__searchProducts_ability");
  assert.equal(ability.kind, "ability");
  const found = searchCatalog([search, send, ability], "search products");
  assert.equal(found[0].id, "searchProducts");
});

test("a search that does not ask for a write ranks reads first", () => {
  // Built by hand: the catalog never lists a telemetry op like this one (op-hygiene.test.mjs
  // covers that), but ranking must still put a read first whenever the query is not a write.
  const tool = (id, effect) => ({
    name: `site__openlibrary_org__${id}`,
    site: "openlibrary.org",
    kind: "operation",
    id,
    effect,
    description: `${id} (${effect}).`,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: effect === "read", destructiveHint: effect !== "read" },
  });
  const tools = [tool("create82Envelope", "write"), tool("getPartialsHomeGenreJson", "read")];
  // A site-wide search used to return the write first only because "c" sorts before "g".
  const readsFirst = searchCatalog(tools, "openlibrary.org");
  assert.deepEqual(
    readsFirst.map((item) => item.id),
    ["getPartialsHomeGenreJson", "create82Envelope"],
  );
  // A search that asks for a write keeps every match, and may put the write first.
  const writes = searchCatalog(tools, "create envelope");
  assert.equal(writes[0]?.id, "create82Envelope");
  const withWrite = searchCatalog(tools, "openlibrary.org write");
  assert.equal(withWrite.length, 1);
  assert.equal(withWrite[0]?.id, "create82Envelope");
  // An irreversible effect sorts after a reversible write.
  assert.deepEqual(
    searchCatalog(
      [tool("deleteAll", "irreversible"), tool("updateNote", "write")],
      "openlibrary.org",
    ).map((item) => item.id),
    ["updateNote", "deleteAll"],
  );
});

test("effect inference treats irreversible words as stronger than GET", () => {
  assert.equal(inferEffect({ method: "GET", text: "checkout" }), "irreversible");
  assert.equal(inferEffect({ method: "POST", text: "create order" }), "write");
  assert.equal(inferEffect({ method: "GET", text: "list senders" }), "read");
  assert.equal(inferEffect({ method: "DELETE", text: "delete-account" }), "irreversible");
  assert.equal(inferEffect({ override: "read", method: "POST", text: "submit" }), "read");
  const taken = new Set();
  const [long] = catalogToolsForSite(
    "shop.example",
    {
      site: "shop.example",
      operations: [
        {
          id: "x".repeat(80),
          method: "GET",
          path: "/x",
          summary: "long",
          params: [],
        },
      ],
    },
    [],
    taken,
  );
  assert.ok(long.name.length <= 64, long.name);
  assert.match(long.name, /^site__shop_example__/);
});
