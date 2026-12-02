import { useEffect, useState, type ReactElement } from "react";
import { chromeFlagSummary, chromeFlagsFor, chromeRelaunchCommand } from "@graft/protocol";

// One quiet line under the cursor box when something needs the user: the daemon link stays
// offline, or Chrome runs without Graft's optional flags. Nothing shows when all is ready; no tour.
// The model nudge is the Connect model card below the box, so it is not repeated here.

const DISMISS_KEY = "graftFlagsNoticeDismissed";
/** The daemon gets this long to answer before the hint shows; a normal connect is faster. */
export const OFFLINE_HINT_DELAY_MS = 4000;

export function ReadinessStrip(props: {
  connected?: boolean | undefined;
  missingChromeFlags?: readonly string[] | undefined;
  platform: string;
  /** Tests skip the wait. */
  offlineDelayMs?: number;
}): ReactElement | null {
  const offline = useLateOffline(props.connected, props.offlineDelayMs ?? OFFLINE_HINT_DELAY_MS);
  // A flag that means nothing on this OS is never shown: a macOS notice must not name the
  // Windows occlusion flag, and its relaunch command must not carry it either.
  const missing = platformMissingFlags(props.missingChromeFlags ?? [], props.platform);
  const key = missing.join(" ");
  const [dismissed, setDismissed] = useState(() => readDismissed() === key);
  if (offline)
    return (
      <p className="readiness-strip" role="status">
        Graft's daemon isn't answering. In a terminal run <code>graft doctor</code>, or{" "}
        <code>graft setup --again</code> if it was never set up.
      </p>
    );
  if (!missing.length || dismissed) return null;
  const command = chromeRelaunchCommand(props.platform, missing);
  return (
    <div className="readiness-strip" role="note">
      <p>{flagNoticeText(missing)}</p>
      <details className="readiness-details">
        <summary>Show relaunch command</summary>
        <code className="readiness-command">{command}</code>
      </details>
      <span className="readiness-actions">
        <button type="button" onClick={() => void navigator.clipboard?.writeText(command)}>
          Copy command
        </button>
        <button
          type="button"
          onClick={() => {
            writeDismissed(key);
            setDismissed(true);
          }}
        >
          Dismiss
        </button>
      </span>
    </div>
  );
}

/** "a", "a and b", "a, b and c": one plain-English list, never a run-on. */
export function joinPlain(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The flags this OS actually has, in the order the daemon reported them. */
export function platformMissingFlags(
  missing: readonly string[],
  platform: string,
): readonly string[] {
  const applicable = new Set(chromeFlagsFor(platform));
  return missing.filter((flag) => applicable.has(flag));
}

/** The one-line notice: plain words, no raw CLI in the empty state. */
export function flagNoticeText(missing: readonly string[]): string {
  return `Optional: Chrome can also keep ${joinPlain(missing.map(chromeFlagSummary))}. Quit Chrome, then relaunch it with the command below.`;
}

function useLateOffline(connected: boolean | undefined, delay: number): boolean {
  const [late, setLate] = useState(connected === false && delay <= 0);
  useEffect(() => {
    if (connected !== false) return setLate(false);
    if (delay <= 0) return setLate(true);
    const timer = setTimeout(() => setLate(true), delay);
    return () => clearTimeout(timer);
  }, [connected, delay]);
  return connected === false && late;
}

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function writeDismissed(value: string): void {
  try {
    localStorage.setItem(DISMISS_KEY, value);
  } catch {
    /* Hidden for this view only. */
  }
}
