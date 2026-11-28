import { useState, type FormEvent, type ReactElement } from "react";
import { ActionRow, SettingsGroup, ValueRow } from "./settings-list.js";
import { accountLine, keychainLine, type SignInChange, type SignInState } from "./sign-in-types.js";

// Agent Accounts: the accounts Graft may sign in with, kept in the OS keychain.

export function AgentPasswordManager(props: {
  state: SignInState | null;
  onChange(change: SignInChange): void;
}): ReactElement {
  const status = keychainLine(props.state);
  const accounts = props.state?.accounts ?? [];
  return (
    <>
      <SettingsGroup
        title="Agent Accounts"
        footer="Only accounts Graft made for itself and accounts you grant it. Your personal password manager is never connected. Graft types these into the page; the model never sees a password or a code."
      >
        <ValueRow
          label="System keychain"
          value={status.value}
          {...(status.detail ? { detail: status.detail } : {})}
          {...(status.tone ? { tone: status.tone } : {})}
        />
      </SettingsGroup>
      <SettingsGroup
        title="Accounts"
        footer="Each account is kept for one Chrome profile and offered only on the exact site it was saved for."
      >
        {accounts.length === 0 && (
          <ValueRow
            label="No accounts yet"
            value=""
            detail="Sign-ups Graft makes, and accounts you grant, show here."
          />
        )}
        {accounts.map((account) => {
          const line = accountLine(account);
          return (
            <ActionRow
              key={`${account.profile}|${account.host}|${account.username}`}
              label={line.label}
              detail={line.detail}
              action={account.source === "agent" ? "Remove" : "Revoke"}
              onClick={() =>
                props.onChange({
                  action: "remove",
                  profile: account.profile,
                  host: account.host,
                  username: account.username,
                })
              }
            />
          );
        })}
        {props.state?.keychain.available && <GrantRow onGrant={props.onChange} />}
      </SettingsGroup>
    </>
  );
}

const EMPTY = { host: "", username: "", password: "", totp: "", profile: "" };

function GrantForm(props: {
  draft: typeof EMPTY;
  ready: boolean;
  set(key: keyof typeof EMPTY): (value: string) => void;
  onCancel(): void;
  onSubmit(event: FormEvent): void;
}): ReactElement {
  const { draft, ready, set, onCancel, onSubmit } = props;
  return (
    <li className="settings-row sign-in-form">
      <form onSubmit={onSubmit} aria-label="Grant account">
        <Field label="Site" placeholder="github.com" value={draft.host} onChange={set("host")} />
        <Field
          label="Username"
          placeholder="you@example.com"
          value={draft.username}
          onChange={set("username")}
        />
        <Field label="Password" type="password" value={draft.password} onChange={set("password")} />
        <Field
          label="Two-factor setup key (optional)"
          placeholder="Setup key or otpauth:// link"
          value={draft.totp}
          onChange={set("totp")}
        />
        <Field
          label="Chrome profile (optional)"
          placeholder="default"
          value={draft.profile}
          onChange={set("profile")}
        />
        <div className="sign-in-form-actions">
          <button type="button" className="graft-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="graft-button" data-tone="primary" disabled={!ready}>
            Save to keychain
          </button>
        </div>
      </form>
    </li>
  );
}

/** `+ Grant account`: one inline form; the password and two-factor key go straight to the keychain. */
function GrantRow({ onGrant }: { onGrant(change: SignInChange): void }): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const set = (key: keyof typeof EMPTY) => (value: string) => setDraft({ ...draft, [key]: value });
  const ready = Boolean(draft.host.trim() && draft.username.trim() && draft.password);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    onGrant({
      action: "grant",
      host: draft.host.trim(),
      username: draft.username.trim(),
      password: draft.password,
      ...(draft.totp.trim() ? { totp: draft.totp.trim() } : {}),
      ...(draft.profile.trim() ? { profile: draft.profile.trim() } : {}),
    });
    setDraft(EMPTY);
    setOpen(false);
  };
  if (!open)
    return (
      <ActionRow
        label="Grant account"
        detail="Let Graft sign in to one of your accounts"
        action="+ Grant account"
        onClick={() => setOpen(true)}
      />
    );
  return (
    <GrantForm
      draft={draft}
      ready={ready}
      set={set}
      onCancel={() => setOpen(false)}
      onSubmit={submit}
    />
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  type?: "password" | "email" | "text";
}): ReactElement {
  return (
    <label className="sign-in-field">
      <span>{props.label}</span>
      <input
        className="settings-row-input"
        type={props.type ?? "text"}
        autoComplete={props.type === "password" ? "new-password" : "off"}
        spellCheck={false}
        value={props.value}
        {...(props.placeholder ? { placeholder: props.placeholder } : {})}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}
