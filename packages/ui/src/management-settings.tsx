import { useMessageSendMode } from "./message-send-mode.js";
import {
  agentInFrontKey,
  hideAgentCursorKey,
  humanLikeInputKey,
  piSlashCommandsKey,
  showThinkingKey,
  useAgentFlag,
} from "./agent-tab-view.js";
import type { ReactElement } from "react";
import type { ManagementSurfaceProps } from "./management-surface-props.js";
import { ORB_REDUCE_MOTION_KEY, ORB_SOUNDS_KEY } from "./orb-prefs.js";
import { PrivacySettings } from "./privacy-settings.js";
import { PermissionModeSettings } from "./permission-mode-control.js";
import { MacLauncherCard } from "./first-run-setup.js";
import { SetupReadinessSettings } from "./setup-readiness.js";
import { RemixSettings } from "./remix-settings.js";
import { platformName } from "./platform.js";
import { ActionRow, MenuRow, SettingsGroup, SwitchRow, ValueRow } from "./settings-list.js";

// Two of Manage's four tabs live here. Browser & Privacy is everything about how Graft runs in
// this browser (appearance, agent tabs, the pill, permissions, privacy, other agents).
// Setup / Health is readiness and the helper. Provider sign-ins and API keys have their own
// top-level tab (ModelAccounts), and My Details folds into Browser & Privacy in home-surface.
// Pruned from this surface: the "Record agent tabs" switch (screen recorders set it with
// `graft settings set recordAgentTabs=true` or `graft record --tabs`; the flag stays) and the
// "Welcome — Show again" action (the first-run welcome still greets new users).

type Theme = "dark" | "midnight" | "light" | "system";

export function BrowserPrivacySettings(props: ManagementSurfaceProps): ReactElement {
  return (
    <div className="settings-groups">
      <AppearanceSettings {...props} />
      <SettingsGroup
        title="Agent permissions"
        footer="Read-only is enforced: Graft can read, navigate and answer, but nothing it does can click, type or submit. Guard asks before anything consequential you did not ask for."
      >
        <PermissionModeSettings />
      </SettingsGroup>
      <ChatSettings />
      <RemixSettings />
      <AgentTabSettings />
      {props.privacy && <PrivacySettings {...props.privacy} />}
      <OutsideAgentsSettings
        {...(props.outsideContext !== undefined ? { outsideContext: props.outsideContext } : {})}
        {...(props.onOutsideContext ? { onOutsideContext: props.onOutsideContext } : {})}
      />
    </div>
  );
}

export function SetupHealthSettings(props: ManagementSurfaceProps): ReactElement {
  return (
    <div className="settings-groups">
      <SetupReadinessSettings
        connected={/^connected/i.test(props.connectionLabel)}
        missingChromeFlags={props.missingChromeFlags}
        platform={platformName}
      />
      <HelperSettings connectionLabel={props.connectionLabel} />
      <MacLauncherCard platform={platformName} />
      <DeveloperOptions />
    </div>
  );
}

function AppearanceSettings(props: ManagementSurfaceProps): ReactElement {
  const [reduceMotion, setReduceMotion] = useAgentFlag(ORB_REDUCE_MOTION_KEY);
  const [sounds, setSounds] = useAgentFlag(ORB_SOUNDS_KEY);
  return (
    <SettingsGroup
      title="Appearance"
      footer="Reduce motion is already on when your system asks for less motion."
    >
      <MenuRow<Theme>
        label="Theme"
        value={props.theme}
        options={[
          ["system", "Match system"],
          ["light", "Light"],
          ["dark", "Dark"],
          ["midnight", "Midnight"],
        ]}
        onChange={props.onTheme}
      />
      <SwitchRow
        label="Reduce motion"
        detail="Animations hold still and nothing slides."
        checked={reduceMotion}
        onChange={setReduceMotion}
      />
      <SwitchRow
        label="Sounds"
        detail="A soft tone when a run starts, needs you, and finishes."
        checked={sounds}
        onChange={setSounds}
      />
    </SettingsGroup>
  );
}

function ChatSettings(): ReactElement {
  const [mode, setMode] = useMessageSendMode();
  const [thinking, setThinking] = useAgentFlag(showThinkingKey, true);
  return (
    <SettingsGroup title="Chats">
      <SwitchRow
        label="Show thinking between steps"
        detail="Graft's reasoning sits between its tool calls in a finished answer's work."
        checked={thinking}
        onChange={setThinking}
      />
      <MenuRow<"followUp" | "steer">
        label="Messages sent while Graft answers"
        value={mode}
        options={[
          ["followUp", "Wait their turn"],
          ["steer", "Steer the answer"],
        ]}
        onChange={setMode}
      />
    </SettingsGroup>
  );
}

function AgentTabSettings(): ReactElement {
  const [inFront, setInFront] = useAgentFlag(agentInFrontKey);
  const [hideCursor, setHideCursor] = useAgentFlag(hideAgentCursorKey);
  const [humanLike, setHumanLike] = useAgentFlag(humanLikeInputKey);
  return (
    <SettingsGroup title="Agent tabs">
      <SwitchRow
        label="Work in front"
        detail="Its tabs open in front so you can watch or record each step. Off: background tabs."
        checked={inFront}
        onChange={setInFront}
      />
      <SwitchRow
        label="Hide Graft's cursor"
        detail="For screen recorders that draw their own."
        checked={hideCursor}
        onChange={setHideCursor}
      />
      <SwitchRow
        label="Human-like mouse and typing"
        detail="Curved pointer and real keystrokes. Off keeps every action fast."
        checked={humanLike}
        onChange={setHumanLike}
      />
    </SettingsGroup>
  );
}

function OutsideAgentsSettings(props: {
  outsideContext?: boolean;
  onOutsideContext?(enabled: boolean): void;
}) {
  return (
    <SettingsGroup
      title="Other agents"
      footer={
        <>
          Titles and addresses only, never page contents. Coding agents read them with{" "}
          <code>graft context</code>.
        </>
      }
    >
      <SwitchRow
        label="Let other agents see my open tabs"
        checked={props.outsideContext === true}
        onChange={(enabled) => props.onOutsideContext?.(enabled)}
      />
    </SettingsGroup>
  );
}

function HelperSettings({ connectionLabel }: { connectionLabel: string }): ReactElement {
  const connected = /^connected/i.test(connectionLabel);
  return (
    <SettingsGroup
      title="This computer"
      footer="Graft's helper app runs its agent and keeps your chats on this computer."
    >
      <ValueRow
        label="Helper app"
        value={connected ? "Connected" : "Not connected"}
        tone={connected ? "ok" : "needs"}
        {...(connected ? {} : { detail: "Run Graft's setup again to repair it." })}
      />
      <ActionRow
        label="Site customizations"
        detail="Scripts and styles Graft adds to sites, and their permissions."
        action="Open"
        onClick={() => window.open("site-scripts.html", "_blank", "noopener")}
      />
    </SettingsGroup>
  );
}

/** For builders: Pi's `/` slash commands in the composer. Off by default. */
function DeveloperOptions(): ReactElement {
  const [slash, setSlash] = useAgentFlag(piSlashCommandsKey);
  return (
    <SettingsGroup title="Developer options">
      <SwitchRow
        label="Enable Pi slash commands (/)"
        detail="Adds Pi's tools and its / commands to the side panel's composer."
        checked={slash}
        onChange={setSlash}
      />
    </SettingsGroup>
  );
}
