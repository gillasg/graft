import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lintOutput,
  assertOutput,
  authAction,
  assertReadIsSafe,
  embeddedToken,
  scriptAuthAction,
} from "../dist/ability-quality.js";

const base = { name: "x", site: "github.com", kind: "read", options: {}, inputs: {}, ways: [] };

test("empty requested field across all rows is refused", () => {
  const issues = lintOutput([{ name: "graft", stars: null }], ["name", "stars"]);
  assert.equal(issues[0].check, "empty_field");
  assert.throws(
    () => assertOutput("repo-stats", [{ stars: null }], ["stars"]),
    /ABILITY_OUTPUT_INVALID/,
  );
});

test("code and markup leftovers are refused", () => {
  for (const bad of ["undefined", "[object Object]", "<div class=a>", "function() {}"])
    assert.equal(lintOutput([{ title: bad }], ["title"])[0]?.check, "leftover", bad);
});

test("badge text in a field and identical rows are refused", () => {
  const rows = [
    { airline: "100% on time", price: 1 },
    { airline: "100% on time", price: 2 },
  ];
  assert.ok(lintOutput([rows]).some((issue) => issue.check === "card_text"));
  assert.ok(lintOutput([[{ a: 1 }, { a: 1 }]]).some((issue) => issue.check === "duplicate_rows"));
});

test("constant and truncated fields are flagged; good rows pass", () => {
  const constant = [
    { c: "same", v: 1 },
    { c: "same", v: 2 },
    { c: "same", v: 3 },
  ];
  assert.ok(lintOutput([constant]).some((issue) => issue.check === "constant_field"));
  assert.equal(lintOutput([{ t: "A long story…" }])[0]?.check, "truncated");
  assert.deepEqual(
    lintOutput([
      [
        { airline: "IndiGo", price: 6368 },
        { airline: "Akasa", price: 6385 },
      ],
    ]),
    [],
  );
});

test("sign-out steps are never a read", () => {
  const ability = {
    ...base,
    ways: [{ kind: "steps", steps: [{ kind: "click", target: { name: "Sign out" } }] }],
  };
  assert.equal(authAction(ability), "Sign out");
  assert.throws(() => assertReadIsSafe(ability), /ABILITY_AUTH_FLOW/);
  assert.doesNotThrow(() => assertReadIsSafe({ ...ability, kind: "write" }));
  assert.equal(scriptAuthAction("await bu.click(1); // update-username"), "update-username");
  assert.equal(scriptAuthAction("await bu.signIn(); return await page.title();"), undefined);
});

test("hardcoded session tokens are refused", () => {
  const script = {
    kind: "script",
    runtime: "page",
    code: `fetch(u, {headers: {"x-csrf-token": "abcdef0123456789abcdef"}})`,
  };
  assert.match(embeddedToken({ ...base, ways: [script] }) ?? "", /csrf/i);
  const live = { kind: "script", runtime: "page", code: `return "zz9988776655443322"` };
  assert.ok(embeddedToken({ ...base, ways: [live] }, ["zz9988776655443322"]));
  const clean = { kind: "script", runtime: "page", code: `const t = document.cookie;` };
  assert.equal(embeddedToken({ ...base, ways: [clean] }), undefined);
});

test("a number that is 0 in most rows is flagged, a few real zeros are not", () => {
  const rows = [
    { title: "a", reading_time_minutes: 0 },
    { title: "b", reading_time_minutes: 0 },
    { title: "c", reading_time_minutes: 7 },
    { title: "d", reading_time_minutes: 0 },
    { title: "e", reading_time_minutes: 0 },
  ];
  const issues = lintOutput(rows, ["title", "reading_time_minutes"]);
  assert.equal(issues[0]?.check, "zero_field");
  assert.equal(issues[0]?.field, "reading_time_minutes");
  const fine = rows.map((row, index) => ({ ...row, reading_time_minutes: index % 2 ? 0 : 4 }));
  assert.deepEqual(lintOutput(fine, ["title", "reading_time_minutes"]), []);
});
