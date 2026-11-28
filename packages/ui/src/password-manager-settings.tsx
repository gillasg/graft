import type { ReactElement } from "react";
import { AgentInboxSettings } from "./agent-inbox-settings.js";
import { AgentPasswordManager } from "./agent-password-manager.js";
import { SettingsGroup, ValueRow } from "./settings-list.js";
import type { SignInChange, SignInState } from "./sign-in-types.js";

/** Manage → Sign-in: Agent Accounts, the Agent Inbox, and what happens otherwise. */
export function PasswordManagerSettings(props: {
  state: SignInState | null;
  loading: boolean;
  onChange(change: SignInChange): void;
}): ReactElement {
  return (
    <div className="settings-groups">
      {props.state?.error && (
        <p className="settings-footnote sign-in-error" role="alert">
          {props.state.error}
        </p>
      )}
      <AgentPasswordManager state={props.state} onChange={props.onChange} />
      <AgentInboxSettings state={props.state} onChange={props.onChange} />
      <SettingsGroup
        title="Everything else"
        footer="A site with no account here, a captcha or a passkey: Graft stops on the sign-in page and hands it to you. You sign in, press I'm done, and it carries on. Chrome's own saved passwords and passkeys work as they always do."
      >
        <ValueRow label="Other sites" value="Handed to you" />
      </SettingsGroup>
    </div>
  );
}
