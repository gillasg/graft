// Small pieces of the cursor overlay: what counts as a click on the page, and where the one box
// sits when it opens in place from its folded bar.

export const AWAY_EVENTS = ["pointerdown", "mousedown", "touchstart"] as const;
/** A focus change this soon after a click on the page is the user's own. */
export const FOCUS_TOUCH_MS = 600;

/**
 * The folded bar opened in place: the box keeps the bar's top-left corner and grows from it,
 * flipping up or left only as far as it must to stay whole inside the viewport.
 */
export function anchoredPlace(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  edge: number,
): { left: number; top: number; origin: string } {
  const maxLeft = Math.max(edge, viewport.width - size.width - edge);
  const maxTop = Math.max(edge, viewport.height - size.height - edge);
  const left = Math.max(edge, Math.min(maxLeft, anchor.x));
  const top = Math.max(edge, Math.min(maxTop, anchor.y));
  const origin = `${left < anchor.x ? "100%" : "0"} ${top < anchor.y ? "100%" : "0"}`;
  return { left, top, origin };
}
