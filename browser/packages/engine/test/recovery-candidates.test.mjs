import assert from "node:assert/strict";
import test from "node:test";
import {
  ambiguousCandidates,
  ambiguousError,
  nameScore,
  nearestCandidates,
  notFoundError,
  openerCandidate,
  queryMissCandidates,
} from "../dist/native-browser-candidates.js";

function node(id, role, name, extra = {}) {
  return {
    nodeId: String(id),
    backendDOMNodeId: id,
    role: { value: role },
    name: { value: name },
    ...extra,
  };
}

test("name similarity prefers the same words", () => {
  assert.equal(nameScore("Edit", "Edit"), 100);
  assert.ok(nameScore("Edit", "Edit order") > nameScore("Edit", "Delete"));
  assert.equal(nameScore("Save", "Cancel"), 0);
});

test("an ambiguous name lists the matches and their rows, not a click", () => {
  const row = node(1, "row", "Order 1182");
  const edit = node(412, "button", "Edit", { parentId: "1" });
  const other = node(431, "button", "Edit", { parentId: "9" });
  const tree = [row, edit, other, node(9, "row", "Order 1175")];
  const candidates = ambiguousCandidates(tree, [edit, other]);
  assert.deepEqual(
    candidates.map((item) => item.id),
    [412, 431],
  );
  assert.equal(candidates[0].context, "row: Order 1182");
  const error = ambiguousError(tree, [edit, other], { role: "button", name: "Edit" });
  assert.equal(error.message, "AMBIGUOUS_TARGET");
  assert.equal(error.recovery.target.name, "Edit");
  assert.equal(error.recovery.candidates.length, 2);
});

test("a missing name offers the nearest control of the same role", () => {
  const tree = [
    node(10, "button", "Save draft"),
    node(11, "heading", "Save"),
    node(12, "button", "Cancel"),
  ];
  const nearest = nearestCandidates(tree, "button", "Save");
  assert.equal(nearest[0].id, 10);
  assert.equal(
    nearest.some((item) => item.id === 11),
    false,
  );
  const error = notFoundError(tree, "button", "Save");
  assert.equal(error.message, "TARGET_NOT_FOUND");
  assert.equal(error.recovery.candidates[0].id, 10);
});

test("a hidden control points at the button that opens its container", () => {
  const toggle = node(7, "button", "Menu", {
    parentId: "2",
    properties: [{ name: "expanded", value: { value: false } }],
  });
  const hidden = node(8, "textbox", "Search", { parentId: "2" });
  const tree = [node(2, "group", "Toolbar"), toggle, hidden];
  const opener = openerCandidate(tree, hidden);
  assert.equal(opener.id, 7);
  assert.equal(opener.name, "Menu");
  assert.equal(openerCandidate(tree, undefined), undefined);
});

test("candidates stay at eight", () => {
  const matches = Array.from({ length: 12 }, (_, index) => node(index + 1, "button", "Edit"));
  assert.equal(ambiguousCandidates(matches, matches).length, 8);
});

test("a typo in the name still finds the control it meant", () => {
  assert.ok(nameScore("Sav chnges", "Save changes") > 0);
  assert.ok(nameScore("Sumbit", "Submit") > 0);
  assert.equal(nameScore("Sumbit", "Cancel"), 0);
  const tree = [node(12, "button", "Save changes"), node(13, "button", "Cancel")];
  assert.deepEqual(
    nearestCandidates(tree, "button", "Sav chnges").map((item) => item.id),
    [12],
  );
});

test("nearest candidates stop at five", () => {
  const tree = Array.from({ length: 9 }, (_, index) => node(index + 1, "button", `Save ${index}`));
  assert.equal(nearestCandidates(tree, "button", "Save").length, 5);
});

test("a page with none of the role says so and offers other roles", () => {
  const tree = [node(20, "checkbox", "Save changes"), node(21, "heading", "Settings")];
  const error = notFoundError(tree, "button", "Save changes");
  assert.match(error.detail, /The page has no button elements/);
  assert.equal(error.recovery.candidates[0].id, 20);
  assert.equal(error.recovery.candidates[0].role, "checkbox");
});

test("a query miss offers up to five similar visible controls (interactive only)", () => {
  const tree = [
    node(21, "heading", "Save changes"),
    node(22, "button", "Save changes"),
    node(23, "link", "Save later"),
    node(24, "button", "Cancel"),
  ];
  const candidates = queryMissCandidates(tree, "Save changes");
  assert.ok(candidates.length <= 5);
  assert.equal(candidates[0].id, 22);
  assert.ok(candidates.every((item) => item.id !== 21));
  assert.deepEqual(queryMissCandidates(tree, ""), []);
});

test("a huge page is scanned only up to the cap", () => {
  const tree = Array.from({ length: 6000 }, (_, index) => node(index + 1, "button", `B${index}`));
  tree.push(node(9999, "button", "Save changes"));
  const started = performance.now();
  const error = notFoundError(tree, "button", "Save changes!");
  assert.ok(performance.now() - started < 500);
  assert.equal(
    (error.recovery.candidates ?? []).some((item) => item.id === 9999),
    false,
  );
});
