// Runtime half of the pre-action sweeper: one bounded look at the tab when the agent's own action
// was blocked, one real click on a reject or close control, then the action runs once more.

import { send } from "./cdp/send.js";
import { evalIsolated } from "./cdp/isolated-world.js";
import { withBrowserDebugger } from "./native-browser-session.js";
import {
  SWEEP_SCAN,
  obstructionKind,
  sweepDecision,
  SWEEPER_KEY,
  type SweepControl,
} from "./native-browser-sweeper.js";

const SETTLE_MS = 350;
const PER_PAGE_MS = 8_000;
const sweptAt = new Map<number, number>();

interface ScanAnswer {
  kindText?: string;
  covering?: boolean;
  controls?: SweepControl[];
}

export interface SweepResult {
  swept: boolean;
  kind?: string;
  label?: string;
  reason?: string;
}

/** The user's sweeper preference: on unless they turned it off. */
export async function sweeperOn(): Promise<boolean> {
  const saved = (await chrome.storage.local.get(SWEEPER_KEY).catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return saved[SWEEPER_KEY] !== false;
}

/** The control and point to click on this tab, or why nothing should be clicked. */
export function sweepPlan(
  scan: ScanAnswer | null,
  options: { enabled: boolean; text?: string },
): SweepResult {
  const controls = Array.isArray(scan?.controls) ? scan.controls : [];
  const text = options.text ?? scan?.kindText;
  const kind = obstructionKind(text ?? "");
  const decision = sweepDecision({
    enabled: options.enabled,
    ...(kind ? { kind } : {}),
    covering: scan?.covering === true,
    controls,
    ...(text ? { text } : {}),
  });
  if (!decision.sweep || !decision.choice) return { swept: false, reason: decision.reason };
  return {
    swept: true,
    kind: kind ?? "overlay",
    label: decision.choice.control.label,
  };
}

async function clickPoint(tabId: number, point: { x: number; y: number }): Promise<void> {
  await withBrowserDebugger(tabId, async (debuggee) => {
    await send(
      debuggee,
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", ...point },
      { label: "sweep" },
    );
    for (const type of ["mousePressed", "mouseReleased"] as const)
      await send(
        debuggee,
        "Input.dispatchMouseEvent",
        { type, ...point, button: "left", clickCount: 1 },
        { label: "sweep" },
      );
  });
}

/**
 * Closes one covering consent banner, promo or tour on this tab, if any and if allowed. One sweep
 * per page per few seconds; the caller's action runs either way.
 */
export async function sweepObstructions(tabId: number): Promise<SweepResult> {
  if (!(await sweeperOn().catch(() => false))) return { swept: false, reason: "off" };
  const last = sweptAt.get(tabId) ?? 0;
  if (Date.now() - last < PER_PAGE_MS) return { swept: false, reason: "already looked" };
  sweptAt.set(tabId, Date.now());
  try {
    const scan = await withBrowserDebugger(tabId, async (debuggee) => {
      const answer = (await evalIsolated<{ result?: { value?: ScanAnswer | null } }>(debuggee, {
        expression: SWEEP_SCAN,
        returnByValue: true,
      })) as { result?: { value?: ScanAnswer | null } } | undefined;
      return answer?.result?.value ?? null;
    });
    const plan = sweepPlan(scan, { enabled: true });
    if (!plan.swept) return plan;
    const point = scan?.controls?.find((control) => control.label === plan.label);
    if (!point) return { swept: false, reason: "the control moved" };
    await clickPoint(tabId, { x: point.x, y: point.y });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return plan;
  } catch {
    return { swept: false, reason: "the page could not be read" };
  }
}

const SWEEP_AFTER = new Set([
  "click",
  "fill",
  "press",
  "hold",
  "paste",
  "pointer",
  "keys",
  "upload",
]);

/**
 * Runs the sweep for an action that was just blocked by a covering overlay. Only a blocked action
 * brings it here, so the agent's own click on a banner's Reject is never pre-empted.
 */
export async function sweepBlockedAction(step: {
  op: string;
  target?: { tabId?: number };
}): Promise<SweepResult | undefined> {
  if (!SWEEP_AFTER.has(step.op) || step.target?.tabId === undefined) return undefined;
  return sweepObstructions(step.target.tabId);
}
