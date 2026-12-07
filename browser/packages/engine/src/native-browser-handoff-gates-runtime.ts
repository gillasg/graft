// The runtime probe for a human-only gate: one isolated-world read of the tab, then the pure
// classifier decides. Nothing here clicks or types; the hand-off owns the pause and the user owns
// the gate.

import { evalIsolated } from "./cdp/isolated-world.js";
import { withBrowserDebugger } from "./native-browser-session.js";
import {
  GATE_SNAPSHOT,
  classifyHumanGate,
  type GateSignals,
  type HumanGate,
} from "./native-browser-handoff-gates.js";

export interface DetectedGate {
  gate: HumanGate;
  signals: GateSignals;
}

/** The human-only gate this tab is showing right now, if any. */
export async function gateInTab(tabId: number): Promise<DetectedGate | undefined> {
  const signals = await withBrowserDebugger(tabId, async (debuggee) => {
    const answer = (await evalIsolated<{ result?: { value?: GateSignals } }>(debuggee, {
      expression: GATE_SNAPSHOT,
      returnByValue: true,
    })) as { result?: { value?: GateSignals } } | undefined;
    return answer?.result?.value;
  }).catch(() => undefined);
  if (!signals) return undefined;
  const gate = classifyHumanGate(signals);
  return gate ? { gate, signals } : undefined;
}
