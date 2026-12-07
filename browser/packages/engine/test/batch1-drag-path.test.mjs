// page.drag keeps taking (x1, y1, x2, y2) and now also takes a path: a curved slider, a drawing,
// a route around a drop zone. The waypoints are sampled into the moves a real pointer makes.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DRAG_MAX_MOVES,
  dragEnds,
  dragWaypoints,
  sampleDragPath,
} from "../dist/observe/drag-path.js";
import { BrowserStepSchema } from "@browserkit/protocol";

const target = {
  clientInstanceId: "00000000-0000-4000-8000-000000000001",
  browserRunId: "00000000-0000-4000-8000-000000000002",
  tabId: 4,
  tabIncarnation: "00000000-0000-4000-8000-000000000003",
};

test("start and end are the plain drag, unchanged", () => {
  assert.deepEqual(dragWaypoints({ x: 1, y: 2, toX: 3, toY: 4 }), [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ]);
  assert.equal(dragWaypoints({}), undefined);
});

test("a path wins over start and end, and its ends are the press and release points", () => {
  const path = [
    { x: 10, y: 10 },
    { x: 20, y: 30 },
    { x: 40, y: 15 },
  ];
  assert.deepEqual(dragWaypoints({ path, x: 0, y: 0, toX: 1, toY: 1 }), path);
  assert.deepEqual(dragEnds(path), { from: { x: 10, y: 10 }, to: { x: 40, y: 15 } });
});

test("sampling walks every waypoint and ends exactly on the last", () => {
  const moves = sampleDragPath(
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ],
    4,
  );
  assert.equal(moves.length, 8);
  assert.deepEqual(moves[0], { x: 2.5, y: 0 });
  assert.deepEqual(moves.at(-1), { x: 10, y: 10 });
  assert.ok(moves.some((point) => point.x === 10 && point.y === 2.5));
});

test("a huge path stays bounded, still ending where the drag must release", () => {
  const path = Array.from({ length: 64 }, (_, index) => ({ x: index * 10, y: index }));
  const moves = sampleDragPath(path, 200);
  assert.ok(moves.length <= DRAG_MAX_MOVES);
  assert.deepEqual(moves.at(-1), { x: 630, y: 63 });
});

test("the pointer step accepts a path and steps, and rejects a one-point path", () => {
  const parsed = BrowserStepSchema.parse({
    op: "pointer",
    target,
    action: "drag",
    x: 1,
    y: 2,
    toX: 3,
    toY: 4,
    path: [
      { x: 1, y: 2 },
      { x: 5, y: 9 },
    ],
    steps: 40,
  });
  assert.equal(parsed.steps, 40);
  assert.equal(parsed.path.length, 2);
  assert.throws(() =>
    BrowserStepSchema.parse({
      op: "pointer",
      target,
      action: "drag",
      x: 1,
      y: 2,
      path: [{ x: 1, y: 2 }],
    }),
  );
});
