import { useEffect, useState, type ReactElement } from "react";
import { SettingsGroup, SwitchRow } from "./settings-list.js";

// Manage → Settings: the opt-in "Handle with Graft" pill on Gmail, Slack and X. Off by default;
// switching it off removes the pill from every open tab at once.

export const REMIX_SETTING_KEY = "graftRemixSites";

function readRemix(): boolean {
  try {
    return localStorage.getItem(REMIX_SETTING_KEY) === "true";
  } catch {
    return false;
  }
}

function writeRemix(on: boolean): void {
  try {
    localStorage.setItem(REMIX_SETTING_KEY, String(on));
  } catch {
    /* Storage may be refused in a private window; the choice lasts this page. */
  }
  const storage = (
    globalThis as {
      chrome?: { storage?: { local?: { set?(items: Record<string, unknown>): Promise<void> } } };
    }
  ).chrome?.storage?.local;
  void Promise.resolve(storage?.set?.({ [REMIX_SETTING_KEY]: on })).catch(() => undefined);
}

export function RemixSettings(): ReactElement {
  const [on, setOn] = useState(readRemix);
  useEffect(() => {
    const sync = (): void => setOn(readRemix());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  return (
    <SettingsGroup
      title="Handle with Graft"
      footer="Adds a small pill on Gmail, Slack and X that starts a chat about the page you are on. Nothing is added to any other site, and nothing is read until you click it."
    >
      <SwitchRow
        label="Show “Handle with Graft” on Gmail, Slack and X"
        checked={on}
        onChange={(next) => {
          setOn(next);
          writeRemix(next);
        }}
      />
    </SettingsGroup>
  );
}
