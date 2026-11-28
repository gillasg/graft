// The one cursor mark, and the colours the page shadow paints with. Pages do not load
// tokens.css, so this module inlines the same values. AMOLED obsidian on every site.

/**
 * A clean stemless pointer: the classic vertical-left OS arrow head without its tail. Pure black
 * obsidian fill, a 1.25px bone specular outline and a soft drop shadow, no inner dot, so it reads
 * on light and dark pages. Its nose is at (1.8, 1.8).
 */
export const CURSOR_PATH = "M 1.8 1.8 L 1.8 18.2 L 6.3 13.9 L 13.4 13.9 Z";

export const CURSOR_VIEWBOX = "0 0 15 20";
export const CURSOR_WIDTH = 16;
export const CURSOR_HEIGHT = 21;
export const IBEAM_PATH = "M2 1.5h8M2 20.5h8M6 1.5v19";

/** Neutral edge glow. Also the badge colour when the product has no colour of its own. */
export const NEUTRAL_GLOW = "#ecebe8";
export const NEEDS_BADGE = "#f5a623";
export const BADGE_FALLBACK = "#f3f3f1";

export const CURSOR_MARK = {
  path: CURSOR_PATH,
  viewBox: CURSOR_VIEWBOX,
  width: CURSOR_WIDTH,
  height: CURSOR_HEIGHT,
  ibeam: IBEAM_PATH,
  ibeamViewBox: "0 0 12 22",
  ibeamWidth: 12,
  ibeamHeight: 22,
  neutralGlow: NEUTRAL_GLOW,
};

/** Island and cursor custom properties. Values match the block at the end of tokens.css. */
export const CURSOR_VARS: Readonly<Record<string, string>> = {
  "--graft-cursor": "#000000",
  "--graft-cursor-stroke": "rgb(243 243 241 / 90%)",
  "--graft-cursor-shadow": "rgb(0 0 0 / 55%)",
  "--graft-island-bg":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-bg-solid": "#000000",
  "--graft-island-surface":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-ink": "#f3f3f1",
  "--graft-island-text": "#f3f3f1",
  "--graft-island-raise": "#f3f3f1",
  "--graft-island-chip": "rgb(243 243 241 / 56%)",
  "--graft-island-muted": "rgb(243 243 241 / 38%)",
  "--graft-island-faint": "rgb(243 243 241 / 34%)",
  "--graft-island-line": "rgb(255 255 255 / 6.5%)",
  "--graft-island-line-strong": "rgb(255 255 255 / 12%)",
  "--graft-island-wash": "rgb(255 255 255 / 8%)",
  "--graft-island-wash-5": "rgb(255 255 255 / 5%)",
  "--graft-island-wash-10": "rgb(255 255 255 / 10%)",
  "--graft-island-wash-strong": "rgb(255 255 255 / 16%)",
  "--graft-island-wash-24": "rgb(255 255 255 / 24%)",
  "--graft-island-spin": "rgb(255 255 255 / 30%)",
  "--graft-island-field": "rgb(255 255 255 / 22%)",
  "--graft-island-ink-soft": "rgb(255 255 255 / 85%)",
  "--graft-island-focus": "rgb(243 243 241 / 60%)",
  "--graft-island-ripple-fill": "rgb(236 235 232 / 16%)",
  "--graft-island-needs":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-needs-soft": "#f5a623",
  "--graft-island-needs-hot": "rgb(245 166 35 / 14%)",
  "--graft-island-needs-ink": "#f5a623",
  "--graft-island-needs-line": "rgb(245 166 35 / 36%)",
  "--graft-island-done":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-error":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-shadow": "rgb(0 0 0 / 25%)",
  "--graft-island-shadow-deep": "rgb(0 0 0 / 60%)",
  "--graft-island-scrim": "transparent",
  "--graft-island-glow": "#ecebe8",
  "--graft-island-glow-line": "rgb(236 235 232 / 40%)",
  "--graft-island-glow-mid": "rgb(236 235 232 / 14%)",
  "--graft-island-glow-soft": "rgb(236 235 232 / 6%)",
  "--graft-island-spot": "transparent",
  "--graft-island-callout":
    "radial-gradient(125% 95% at 50% 0%, rgb(255 255 255 / 5.5%) 0%, rgb(255 255 255 / 0%) 56%), #000000",
  "--graft-island-callout-shadow": "rgb(0 0 0 / 30%)",
  "--graft-island-ripple": "rgb(236 235 232 / 40%)",
  "--graft-island-keys": "#000000",
  "--graft-island-ring": "rgb(236 235 232 / 55%)",
  "--graft-island-trail": "rgb(236 235 232 / 30%)",
  "--graft-island-badge": "#f3f3f1",
  "--graft-island-dot": "#f3f3f1",
  "--graft-island-rec": "#ecebe8a3",
  "--graft-island-edge":
    "inset 0 1px 0 rgb(255 255 255 / 20%), inset 0 0 0 1px rgb(255 255 255 / 11%), 0 0 0 1px rgb(0 0 0 / 92%)",
  "--graft-island-elev":
    "inset 0 1px 0 rgb(255 255 255 / 20%), inset 0 0 0 1px rgb(255 255 255 / 11%), 0 0 0 1px rgb(0 0 0 / 92%)",
  "--graft-island-rim":
    "inset 0 1px 0 rgb(255 255 255 / 20%), inset 0 0 0 1px rgb(255 255 255 / 11%)",
  "--graft-island-spring": "440ms cubic-bezier(0.22, 1, 0.36, 1)",
  "--graft-fs-xs": "11px",
  "--graft-fs-sm": "12px",
  "--graft-fs-md": "13px",
  "--graft-r-8": "8px",
  "--graft-r-md": "10px",
  "--graft-r-12": "12px",
  "--graft-r-14": "14px",
  "--graft-r-18": "18px",
  "--graft-r-full": "999px",
  "--graft-r-half": "50%",
};

export const CURSOR_TOKEN_CSS =
  ":host{" +
  Object.entries(CURSOR_VARS)
    .map(([name, value]) => name + ":" + value)
    .join(";") +
  "}";

/** Ease-out cubic along the same bent quadratic the engine cursor has always used. */
export function glideDuration(distance: number): number {
  return Math.min(520, 140 + distance * 0.45);
}

export function glidePoint(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  t: number,
): { x: number; y: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const distance = Math.hypot(dx, dy);
  const bend = Math.min(80, distance * 0.18);
  const cx = fromX + dx / 2 - (dy / (distance || 1)) * bend;
  const cy = fromY + dy / 2 + (dx / (distance || 1)) * bend;
  const eased = 1 - Math.pow(1 - t, 3);
  const rest = 1 - eased;
  return {
    x: rest * rest * fromX + 2 * rest * eased * cx + eased * eased * toX,
    y: rest * rest * fromY + 2 * rest * eased * cy + eased * eased * toY,
  };
}

/**
 * The one marker every overlay host carries (the orb, the hand-off card, labels, annotations), so
 * the engine leaves those subtrees out of what the agent reads. It names nothing: it looks like a
 * framework's scoped-style attribute, and a page scanning for our name finds nothing.
 */
export const OVERLAY_ATTR = "data-v-7f3a2c1e";
/** The extension overlay (the one cursor + pill) sets OVERLAY_ATTR to this value. */
export const UNIFIED_OVERLAY_VALUE = "u";
/** Kept for callers that mark the unified overlay host: the same opaque attribute. */
export const UNIFIED_OVERLAY_ATTR = OVERLAY_ATTR;

/**
 * Where the working pill goes: always beside the cursor's tip, so the cursor and its pill read as
 * one thing wherever the agent moves. `at` is the tip, `size` the pill's box and `view` the
 * viewport (all in viewport pixels). The pill sits down-right of the tip, flips to the left or
 * above it when it would run off an edge, and is kept `edge` pixels inside the viewport. The tip
 * itself (where a click lands) is never under the pill. Self-contained: the page painter inlines
 * it by source.
 */
export function pillBeside(
  at: { x: number; y: number },
  size: { w: number; h: number },
  view: { w: number; h: number },
  edge?: number,
): { x: number; y: number } {
  const inset = typeof edge === "number" ? edge : 8;
  let x = at.x + 18;
  let y = at.y + 20;
  if (x + size.w > view.w - inset) x = at.x - 6 - size.w;
  if (y + size.h > view.h - inset) y = at.y - 6 - size.h;
  x = Math.max(inset, Math.min(view.w - inset - size.w, x));
  y = Math.max(inset, Math.min(view.h - inset - size.h, y));
  return { x: Math.round(x), y: Math.round(y) };
}
