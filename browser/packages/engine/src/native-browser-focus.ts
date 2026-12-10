// Background mode: normal runs stay in background tabs and never pull Chrome to the front.
// The policy is pure so every focus decision reads the same way and tests can pin it down.
// Explicit foreground actions pass `explicitForeground` (a hand-off waiting on the user, a
// sign-in that needs a visible tab, Work in front) and always come forward.

/** chrome.storage.local key for the background-mode setting (Settings mirrors it here). */
export const BACKGROUND_MODE_KEY = "graftBackgroundMode";

export interface FocusPolicy {
  /** Normal runs keep their tabs in the background; focus-stealing calls are held back. */
  backgroundMode: boolean;
  /** The user asked for the agent's work in front (filming, watching): foreground wins. */
  agentInFront: boolean;
  /** This one action genuinely needs a visible tab, whatever the settings say. */
  explicitForeground?: boolean;
}

/** Background mode is on unless the user explicitly turned it off (fresh installs: on). */
export function backgroundModeFromStored(value: unknown): boolean {
  return value !== false && value !== "off";
}

/** Whether a focus-stealing call may run under this policy. */
export function mayBringToFront(policy: FocusPolicy): boolean {
  if (policy.explicitForeground || policy.agentInFront) return true;
  return !policy.backgroundMode;
}
