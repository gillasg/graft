import type { ReactElement, ReactNode } from "react";
import { chromeFlagsFor, chromeRelaunchCommand } from "@graft/protocol";
import { copyTextToClipboard } from "./clipboard.js";
import { backgroundModeKey, passwordManagerAutofillKey, useAgentFlag } from "./agent-tab-view.js";
import { ActionRow, SettingsGroup, SwitchRow, ValueRow } from "./settings-list.js";

// Settings → Setup & Chrome Readiness: every one-time Chrome choice as a live status card with
// the honest cost of skipping it. Permanent here; first install opens Settings on it once.

export type ReadinessCardKey = "silent-debugger" | "password-manager" | "background" | "daemon";

export interface ReadinessCard {
  key: ReadinessCardKey;
  title: string;
  ready: boolean;
  detail: string;
  /** The plain tradeoff, shown on the card itself: "If you skip this, …". */
  skipText: string;
  /** Copy-command cards (debugger flag, daemon): the command the button copies. */
  command?: string;
  /** Switch cards: which stored setting the switch writes. */
  switchKey?: "passwordManagerAutofill" | "backgroundMode";
}

const SILENT_DEBUGGER_FLAG = "--silent-debugger-extension-api";

export function setupReadinessCards(input: {
  connected: boolean;
  missingChromeFlags?: readonly string[] | undefined;
  platform: string;
  passwordManagerAutofill: boolean;
  backgroundMode: boolean;
}): ReadinessCard[] {
  return [
    silentDebuggerCard(input),
    passwordManagerCard(input.passwordManagerAutofill),
    backgroundCard(input.backgroundMode),
    daemonCard(input.connected),
  ];
}

function silentDebuggerCard(input: {
  missingChromeFlags?: readonly string[] | undefined;
  platform: string;
}): ReadinessCard {
  const applicable = new Set(chromeFlagsFor(input.platform));
  const missing = (input.missingChromeFlags ?? []).filter((flag) => applicable.has(flag));
  const ready = !missing.includes(SILENT_DEBUGGER_FLAG);
  return {
    key: "silent-debugger",
    title: "Hide Chrome's debugger banner",
    ready,
    detail: ready
      ? "Chrome is running with the silent debugger flag."
      : "Quit Chrome, then relaunch it with Graft's flag (the copyable command below).",
    skipText:
      "If you skip this, Chrome displays the 'Graft started debugging this browser' banner on controlled tabs.",
    ...(ready ? {} : { command: chromeRelaunchCommand(input.platform, missing) }),
  };
}

function passwordManagerCard(on: boolean): ReadinessCard {
  return {
    key: "password-manager",
    title: "Use your password manager, not Chrome's autofill",
    ready: on,
    detail: on
      ? "Graft can pick your manager's first suggestion and keeps Chrome's dropdown out of the way."
      : "Turn this on to let Graft use Proton Pass, 1Password or Bitwarden suggestions on sign-in forms.",
    skipText:
      "If you skip this, Chrome's built-in password/address autofill dropdown can cover your password manager popup during automated logins.",
    switchKey: "passwordManagerAutofill",
  };
}

function backgroundCard(on: boolean): ReadinessCard {
  return {
    key: "background",
    title: "Run in the background without stealing focus",
    ready: on,
    detail: on
      ? "Normal runs stay in background tabs and do not pull Chrome to the front."
      : "Turn this on so normal work does not yank Chrome to the front on macOS or Windows.",
    skipText:
      "If you skip this, a background run may yank Chrome to the front while you work in another app.",
    switchKey: "backgroundMode",
  };
}

function daemonCard(connected: boolean): ReadinessCard {
  return {
    key: "daemon",
    title: "Local helper (daemon) connection",
    ready: connected,
    detail: connected
      ? "The local helper answers."
      : "Run `graft doctor` in a terminal, or `graft setup --again` if Graft was never set up.",
    skipText:
      "If you skip this, chats cannot reach your models or your saved site knowledge until the helper answers.",
    ...(connected ? {} : { command: "graft doctor" }),
  };
}

function ReadinessStatus({ ready }: { ready: boolean }): ReactElement {
  return (
    <span className="setup-readiness-status" data-ready={String(ready)}>
      <span className="setup-readiness-dot" aria-hidden="true" />
      {ready ? "Ready" : "Needs attention"}
    </span>
  );
}

function cardLabel(card: ReadinessCard): ReactNode {
  return (
    <>
      {card.title} <ReadinessStatus ready={card.ready} />
    </>
  );
}

function cardDetail(card: ReadinessCard): ReactNode {
  return (
    <>
      {card.detail} <span className="setup-readiness-skip">{card.skipText}</span>
    </>
  );
}

function ReadinessRow(props: {
  card: ReadinessCard;
  passwordManagerAutofill: boolean;
  backgroundMode: boolean;
  onPasswordManager(on: boolean): void;
  onBackground(on: boolean): void;
}): ReactElement {
  const { card } = props;
  if (card.switchKey === "passwordManagerAutofill")
    return (
      <SwitchRow
        label={cardLabel(card)}
        detail={cardDetail(card)}
        checked={props.passwordManagerAutofill}
        onChange={props.onPasswordManager}
      />
    );
  if (card.switchKey === "backgroundMode")
    return (
      <SwitchRow
        label={cardLabel(card)}
        detail={cardDetail(card)}
        checked={props.backgroundMode}
        onChange={props.onBackground}
      />
    );
  if (card.command)
    return (
      <ActionRow
        label={cardLabel(card)}
        detail={cardDetail(card)}
        action="Copy command"
        tone="needs"
        onClick={() => void copyTextToClipboard(card.command as string).catch(() => undefined)}
      />
    );
  return (
    <ValueRow
      label={card.title}
      value={<ReadinessStatus ready={card.ready} />}
      detail={cardDetail(card)}
      tone="ok"
    />
  );
}

export function SetupReadinessSettings(props: {
  connected: boolean;
  missingChromeFlags?: readonly string[] | undefined;
  platform: string;
}): ReactElement {
  const [passwordManagerAutofill, setPasswordManagerAutofill] = useAgentFlag(
    passwordManagerAutofillKey,
  );
  const [backgroundMode, setBackgroundMode] = useAgentFlag(backgroundModeKey, true);
  const cards = setupReadinessCards({
    connected: props.connected,
    missingChromeFlags: props.missingChromeFlags,
    platform: props.platform,
    passwordManagerAutofill,
    backgroundMode,
  });
  return (
    <SettingsGroup title="Setup & Chrome Readiness">
      {cards.map((card) => (
        <ReadinessRow
          key={card.key}
          card={card}
          passwordManagerAutofill={passwordManagerAutofill}
          backgroundMode={backgroundMode}
          onPasswordManager={setPasswordManagerAutofill}
          onBackground={setBackgroundMode}
        />
      ))}
    </SettingsGroup>
  );
}
