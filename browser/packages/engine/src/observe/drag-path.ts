// A drag is often a path, not a line: a curved slider, a signature, a rotated map or an item
// dragged around a drop zone. These helpers turn waypoints into the points a real pointer visits,
// and keep the straight A→B call working exactly as before.

export interface DragPoint {
  x: number;
  y: number;
}

/** Most pointer moves one drag may make, however many waypoints it names. */
export const DRAG_MAX_MOVES = 400;
/** Points between two waypoints when the caller names none. */
export const DRAG_DEFAULT_STEPS = 20;

/**
 * The moves between the waypoints: `steps` points between each pair, the first waypoint excluded
 * and the last included, so consecutive segments join without a repeated point. Bounded by
 * DRAG_MAX_MOVES, keeping the press and the release points.
 */
export function sampleDragPath(
  path: readonly DragPoint[],
  steps = DRAG_DEFAULT_STEPS,
): DragPoint[] {
  const points = path.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (points.length < 2) return points.slice(0, 1);
  const perPair = Math.max(1, Math.floor(steps));
  const total = (points.length - 1) * perPair;
  const scale = total > DRAG_MAX_MOVES ? DRAG_MAX_MOVES / total : 1;
  const out: DragPoint[] = [];
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1] as DragPoint;
    const to = points[index] as DragPoint;
    const count = Math.max(1, Math.round(perPair * scale));
    for (let step = 1; step <= count; step++) {
      const t = step / count;
      out.push({
        x: Math.round((from.x + (to.x - from.x) * t) * 100) / 100,
        y: Math.round((from.y + (to.y - from.y) * t) * 100) / 100,
      });
    }
  }
  const last = points.at(-1);
  if (last && out.length && (out.at(-1)?.x !== last.x || out.at(-1)?.y !== last.y))
    out.push({ x: last.x, y: last.y });
  return out.slice(0, DRAG_MAX_MOVES);
}

/** Waypoints for a call: an explicit path, or start and end. Undefined when the step is not a drag. */
export function dragWaypoints(step: {
  path?: readonly DragPoint[] | undefined;
  x?: number | undefined;
  y?: number | undefined;
  toX?: number | undefined;
  toY?: number | undefined;
}): DragPoint[] | undefined {
  if (step.path && step.path.length >= 2) return [...step.path];
  if (step.x === undefined || step.y === undefined) return undefined;
  if (step.toX === undefined || step.toY === undefined) return undefined;
  return [
    { x: step.x, y: step.y },
    { x: step.toX, y: step.toY },
  ];
}

/** Where the press happens and where the release happens, for a waypoint list. */
export function dragEnds(
  path: readonly DragPoint[],
): { from: DragPoint; to: DragPoint } | undefined {
  const from = path[0];
  const to = path.at(-1);
  return from && to ? { from, to } : undefined;
}
