import assert from "node:assert/strict";
import test from "node:test";
import { citationParts, niceScale, parseVisualize } from "../dist/visualize-spec.js";

test("visualize charts parse strictly: numeric points only, series capped", () => {
  const spec = parseVisualize(
    JSON.stringify({
      type: "bar",
      title: "Sales",
      data: [{ label: "Mon", value: 3 }, { label: "Tue", value: "x" }, 5],
      sources: [{ title: "Shop", url: "https://shop.test" }, { url: "javascript:alert(1)" }],
    }),
  );
  assert.equal(spec.type, "bar");
  assert.deepEqual(spec.series[0].points, [
    { label: "Mon", value: 3 },
    { label: "3", value: 5 },
  ]);
  assert.equal(spec.sources.length, 1);
  assert.match(parseVisualize("{nope").error, /not valid JSON/);
  assert.match(parseVisualize('{"type":"bar","data":[]}').error, /no numeric data/);
  assert.match(parseVisualize('{"type":"script"}').error, /type must be/);
});

test("cards keep only http links and citations point at real sources", () => {
  const card = parseVisualize(
    JSON.stringify({
      type: "card",
      title: "Lamp",
      image: "data:image/png;base64,AAAA",
      fields: [{ label: "Price", value: 2499 }],
      body: "Cheapest [1], rated [2], ignored [9].",
      sources: ["https://a.test", "https://b.test"],
    }),
  );
  assert.equal(card.image, undefined);
  assert.deepEqual(card.fields, [{ label: "Price", value: "2499" }]);
  assert.deepEqual(citationParts(card.body, card.sources.length), [
    "Cheapest ",
    1,
    ", rated ",
    2,
    ", ignored [9].",
  ]);
});

test("chart scales include zero and round ticks", () => {
  const scale = niceScale([12, 47, 33]);
  assert.equal(scale.min, 0);
  assert.ok(scale.max >= 47);
  assert.ok(scale.ticks.length >= 3 && scale.ticks.length <= 7);
});
