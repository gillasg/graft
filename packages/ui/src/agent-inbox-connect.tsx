import { useEffect, useState, type FormEvent, type ReactElement } from "react";
import { Field } from "./agent-password-manager.js";
import { Segmented } from "./segmented.js";
import { ActionRow, MenuRow, ValueRow } from "./settings-list.js";
import { PRESETS, type SignInChange, type SignInInbox, type SignInState } from "./sign-in-types.js";

// `+ Connect inbox`: a preset fills the servers. Gmail and Outlook can sign in with OAuth (the
// user's own OAuth client; the provider's page opens in a tab) or an App Password. Either way the
// secret goes once to the daemon and on into the keychain; the form is cleared straight after.

type Method = "password" | "oauth";

const METHODS: ReadonlyArray<readonly [Method, string]> = [
  ["password", "App Password"],
  ["oauth", "OAuth"],
];

const EMPTY = {
  address: "",
  password: "",
  preset: "gmail" as SignInInbox["preset"],
  method: "password" as Method,
  clientId: "",
  clientSecret: "",
  imapHost: "",
  smtpHost: "",
};

type Draft = typeof EMPTY;

const oauthCapable = (preset: Draft["preset"]): boolean =>
  preset === "gmail" || preset === "outlook";

/** Outlook defaults to OAuth (Microsoft is retiring App Passwords); Gmail to an App Password. */
function withPreset(draft: Draft, preset: Draft["preset"]): Draft {
  return { ...draft, preset, method: preset === "outlook" ? "oauth" : "password" };
}

function isReady(draft: Draft): boolean {
  if (!draft.address.includes("@")) return false;
  if (draft.method === "oauth") return Boolean(draft.clientId.trim());
  return Boolean(draft.password && (draft.preset !== "custom" || draft.imapHost.trim()));
}

function toChange(draft: Draft): SignInChange {
  const address = draft.address.trim();
  if (draft.method === "oauth")
    return {
      action: "inbox_oauth_start",
      address,
      preset: draft.preset,
      provider: draft.preset === "outlook" ? "microsoft" : "google",
      clientId: draft.clientId.trim(),
      ...(draft.clientSecret.trim() ? { clientSecret: draft.clientSecret.trim() } : {}),
    };
  return {
    action: "inbox_connect",
    address,
    password: draft.password,
    preset: draft.preset,
    ...(draft.preset === "custom"
      ? {
          imapHost: draft.imapHost.trim(),
          smtpHost: draft.smtpHost.trim() || draft.imapHost.trim(),
        }
      : {}),
  };
}

function SecretFields({ draft, onDraft }: { draft: Draft; onDraft(d: Draft): void }) {
  if (draft.method === "oauth")
    return (
      <>
        <Field
          label="OAuth client ID"
          placeholder={
            draft.preset === "outlook" ? "Azure app (client) ID" : "….apps.googleusercontent.com"
          }
          value={draft.clientId}
          onChange={(clientId) => onDraft({ ...draft, clientId })}
        />
        <Field
          label="Client secret (optional)"
          type="password"
          value={draft.clientSecret}
          onChange={(clientSecret) => onDraft({ ...draft, clientSecret })}
        />
      </>
    );
  return (
    <Field
      label="App Password"
      type="password"
      value={draft.password}
      onChange={(password) => onDraft({ ...draft, password })}
    />
  );
}

function ServerFields({ draft, onDraft }: { draft: Draft; onDraft(d: Draft): void }) {
  if (draft.preset !== "custom") return null;
  return (
    <>
      <Field
        label="IMAP server"
        placeholder="imap.example.com"
        value={draft.imapHost}
        onChange={(imapHost) => onDraft({ ...draft, imapHost })}
      />
      <Field
        label="SMTP server"
        placeholder="smtp.example.com"
        value={draft.smtpHost}
        onChange={(smtpHost) => onDraft({ ...draft, smtpHost })}
      />
    </>
  );
}

function ConnectForm(props: {
  draft: Draft;
  onDraft(draft: Draft): void;
  onCancel(): void;
  onSubmit(event: FormEvent): void;
}): ReactElement {
  const { draft, onDraft, onCancel, onSubmit } = props;
  const oauth = draft.method === "oauth";
  return (
    <>
      <MenuRow
        label="Provider"
        value={draft.preset}
        options={PRESETS}
        onChange={(preset) => onDraft(withPreset(draft, preset))}
      />
      <li className="settings-row sign-in-form">
        <form onSubmit={onSubmit} aria-label="Connect inbox">
          {oauthCapable(draft.preset) && (
            <Segmented<Method>
              label="Sign-in method"
              value={draft.method}
              options={METHODS}
              onChange={(method) => onDraft({ ...draft, method })}
            />
          )}
          <Field
            label="Email address"
            type="email"
            value={draft.address}
            onChange={(address) => onDraft({ ...draft, address })}
          />
          <SecretFields draft={draft} onDraft={onDraft} />
          <ServerFields draft={draft} onDraft={onDraft} />
          <div className="sign-in-form-actions">
            <button type="button" className="graft-button" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="submit"
              className="graft-button"
              data-tone="primary"
              disabled={!isReady(draft)}
            >
              {oauth ? "Sign in" : "Test & Save"}
            </button>
          </div>
        </form>
      </li>
    </>
  );
}

/** While an OAuth sign-in is open in another tab: cleared once the inbox appears or it fails. */
function useWaiting(state: SignInState | null): [string | null, (address: string | null) => void] {
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting || !state) return;
    if (state.error || state.inboxes.some((inbox) => inbox.address === waiting)) setWaiting(null);
  }, [state, waiting]);
  return [waiting, setWaiting];
}

export function ConnectRow({
  state,
  onConnect,
}: {
  state: SignInState | null;
  onConnect(change: SignInChange): void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [waiting, setWaiting] = useWaiting(state);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!isReady(draft)) return;
    if (draft.method === "oauth") setWaiting(draft.address.trim().toLowerCase());
    onConnect(toChange(draft));
    setDraft(EMPTY);
    setOpen(false);
  };
  if (waiting)
    return (
      <ValueRow
        label={waiting}
        value="Waiting for sign-in…"
        detail="Finish signing in in the new tab"
      />
    );
  if (!open)
    return (
      <ActionRow
        label="Connect inbox"
        detail="Starts with OTP & verification only"
        action="+ Connect inbox"
        onClick={() => setOpen(true)}
      />
    );
  return (
    <ConnectForm
      draft={draft}
      onDraft={setDraft}
      onCancel={() => setOpen(false)}
      onSubmit={submit}
    />
  );
}
