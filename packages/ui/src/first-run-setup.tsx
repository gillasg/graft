import type { ReactElement } from "react";
import { copyTextToClipboard } from "./clipboard.js";

// First run, in plain cards: what is ready and what is not, with the one thing to do about each.
// Nothing here is a tour; each check is a line, and the last one is the way forward.

export interface SetupCheck {
  key: "extension" | "daemon" | "model" | "browser";
  label: string;
  ready: boolean;
  detail: string;
}

export function setupChecks(input: {
  connected?: boolean | undefined;
  modelCount?: number | undefined;
  missingChromeFlags?: readonly string[] | undefined;
}): SetupCheck[] {
  const connected = input.connected !== false;
  const models = input.modelCount ?? 0;
  const flags = input.missingChromeFlags ?? [];
  return [
    { key: "extension", label: "Extension", ready: true, detail: "Graft is installed." },
    {
      key: "daemon",
      label: "Local helper",
      ready: connected,
      detail: connected ? "The local helper answers." : "Run `graft setup` in a terminal.",
    },
    {
      key: "model",
      label: "Model",
      ready: models > 0,
      detail: models > 0 ? "A model is connected." : "Connect a model to start.",
    },
    {
      key: "browser",
      label: "Browser",
      ready: connected && !flags.length,
      detail: flags.length
        ? "Chrome needs one optional flag; the notice below has the command."
        : "Chrome and Graft are talking.",
    },
  ];
}

export function FirstRunSetup({
  checks,
  suggestions = [],
  onSuggestion,
}: {
  checks: readonly SetupCheck[];
  suggestions?: readonly string[];
  onSuggestion?(text: string): void;
}): ReactElement | null {
  const waiting = checks.filter((check) => !check.ready);
  if (!waiting.length && !suggestions.length) return null;
  return (
    <section className="first-run-setup" aria-label="Getting Graft ready">
      <ul className="setup-checks">
        {checks.map((check) => (
          <li key={check.key} data-ready={String(check.ready)}>
            <span className="setup-dot" aria-hidden="true" />
            <span className="setup-label">{check.label}</span>
            <span className="setup-detail">{check.detail}</span>
          </li>
        ))}
      </ul>
      {suggestions.length > 0 && onSuggestion && (
        <div className="setup-suggestions" aria-label="From your history">
          <p>From the sites you already use</p>
          <ul>
            {suggestions.map((text) => (
              <li key={text}>
                <button type="button" onClick={() => onSuggestion(text)}>
                  {text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** macOS: the one-click launcher card, so nobody has to discover `--quiet-bar` in a terminal. */
export function MacLauncherCard({ platform }: { platform: string }): ReactElement | null {
  if (!/mac/i.test(platform)) return null;
  const command = "graft setup --quiet-bar";
  return (
    <section className="mac-launcher-card" aria-label="Graft Chrome launcher">
      <div>
        <h3>Graft Chrome</h3>
        <p>
          Starts Chrome with Graft&apos;s flags from Spotlight, and can replace Chrome in the Dock.
          Run this once in a terminal:
        </p>
      </div>
      <div className="mac-launcher-actions">
        <code>{command}</code>
        <button type="button" onClick={() => void copyTextToClipboard(command)}>
          Copy command
        </button>
      </div>
      <p className="mac-launcher-note">
        Then drag <strong>Graft Chrome</strong> from Applications to the Dock.
      </p>
    </section>
  );
}
