import { useState, type FormEvent, type ReactElement } from "react";
import { Field } from "./agent-password-manager.js";
import { ActionRow, MenuRow, SettingsGroup, ValueRow } from "./settings-list.js";
import {
  PRESETS,
  TIERS,
  inboxStatus,
  parseSenders,
  tierLabel,
  type SignInChange,
  type SignInInbox,
  type SignInState,
  type SignInTierName,
} from "./sign-in-types.js";

// The Agent Inbox: the user's own mailbox, reached over IMAP and SMTP from this computer, with
// one of three permissions the daemon enforces. The App Password goes straight to the keychain.

export function AgentInboxSettings(props: {
  state: SignInState | null;
  onChange(change: SignInChange): void;
}): ReactElement {
  const inboxes = props.state?.inboxes ?? [];
  return (
    <>
      <SettingsGroup
        title="Agent Inbox"
        footer="Graft talks to your mail server directly from this computer; no Graft server is involved. Use an App Password, never your main password."
      >
        {inboxes.map((inbox) => (
          <InboxRow key={inbox.address} inbox={inbox} onChange={props.onChange} />
        ))}
        {props.state?.keychain.available ? (
          <ConnectRow onConnect={props.onChange} />
        ) : (
          <ValueRow label="Connect inbox" value="Needs the system keychain" tone="needs" />
        )}
      </SettingsGroup>
      {inboxes.map((inbox) => (
        <InboxPermissions key={inbox.address} inbox={inbox} onChange={props.onChange} />
      ))}
    </>
  );
}

function InboxRow({
  inbox,
  onChange,
}: {
  inbox: SignInInbox;
  onChange(change: SignInChange): void;
}): ReactElement {
  const status = inboxStatus(inbox);
  return (
    <>
      <ValueRow
        label={inbox.address}
        value={status.value}
        detail={`${tierLabel(inbox.tier)} · ${inbox.imapHost}`}
        {...(status.tone ? { tone: status.tone } : {})}
      />
      <ActionRow
        label="Check the connection"
        action="Test"
        onClick={() => onChange({ action: "inbox_test", address: inbox.address })}
      />
      <ActionRow
        label="Disconnect"
        detail="The App Password leaves the keychain"
        action="Disconnect"
        onClick={() => onChange({ action: "inbox_disconnect", address: inbox.address })}
      />
    </>
  );
}

/** The three permissions as one native list; Full permissions asks for a go-ahead first. */
function InboxPermissions({
  inbox,
  onChange,
}: {
  inbox: SignInInbox;
  onChange(change: SignInChange): void;
}): ReactElement {
  const [pending, setPending] = useState<SignInTierName | null>(null);
  const choose = (tier: SignInTierName): void => {
    if (tier === inbox.tier) return;
    if (tier === "full") return setPending(tier);
    setPending(null);
    onChange({ action: "inbox_configure", address: inbox.address, tier });
  };
  return (
    <SettingsGroup title={`What Graft may do with ${inbox.address}`}>
      {TIERS.map((item) => (
        <li key={item.tier} className="settings-row">
          <label>
            <span className="settings-row-text">
              <span>{item.label}</span>
              <small>{item.detail}</small>
            </span>
            <input
              type="radio"
              name={`tier-${inbox.address}`}
              checked={inbox.tier === item.tier}
              onChange={() => choose(item.tier)}
            />
          </label>
        </li>
      ))}
      {pending === "full" && (
        <li className="settings-row sign-in-confirm">
          <div>
            <span className="settings-row-text">
              <span>Allow Graft to send email from this inbox?</span>
              <small>Each send still waits for you to approve that exact message.</small>
            </span>
            <button type="button" className="graft-button" onClick={() => setPending(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="ink-amber-glass"
              onClick={() => {
                setPending(null);
                onChange({ action: "inbox_configure", address: inbox.address, tier: "full" });
              }}
            >
              Allow sending
            </button>
          </div>
        </li>
      )}
      {inbox.tier !== "otp_verification" && <SenderLists inbox={inbox} onChange={onChange} />}
    </SettingsGroup>
  );
}

function SenderLists({
  inbox,
  onChange,
}: {
  inbox: SignInInbox;
  onChange(change: SignInChange): void;
}): ReactElement {
  const [allow, setAllow] = useState(inbox.allow.join(", "));
  const [block, setBlock] = useState(inbox.block.join(", "));
  const save = (event: FormEvent): void => {
    event.preventDefault();
    onChange({
      action: "inbox_configure",
      address: inbox.address,
      allow: parseSenders(allow),
      block: parseSenders(block),
    });
  };
  return (
    <li className="settings-row sign-in-form">
      <form onSubmit={save} aria-label="Senders">
        <Field
          label="Only these senders (optional)"
          placeholder="alice@corp.com, corp.com"
          value={allow}
          onChange={setAllow}
        />
        <Field
          label="Never these senders"
          placeholder="newsletter.com"
          value={block}
          onChange={setBlock}
        />
        <div className="sign-in-form-actions">
          <button type="submit" className="graft-button">
            Save senders
          </button>
        </div>
      </form>
    </li>
  );
}

const EMPTY = {
  address: "",
  password: "",
  preset: "gmail" as SignInInbox["preset"],
  imapHost: "",
  smtpHost: "",
};

function ConnectForm(props: {
  draft: typeof EMPTY;
  ready: boolean;
  onDraft(draft: typeof EMPTY): void;
  onCancel(): void;
  onSubmit(event: FormEvent): void;
}): ReactElement {
  const { draft, ready, onDraft, onCancel, onSubmit } = props;
  const custom = draft.preset === "custom";
  return (
    <>
      <MenuRow
        label="Provider"
        value={draft.preset}
        options={PRESETS}
        onChange={(preset) => onDraft({ ...draft, preset })}
      />
      <li className="settings-row sign-in-form">
        <form onSubmit={onSubmit} aria-label="Connect inbox">
          <Field
            label="Email address"
            type="email"
            value={draft.address}
            onChange={(address) => onDraft({ ...draft, address })}
          />
          <Field
            label="App Password"
            type="password"
            value={draft.password}
            onChange={(password) => onDraft({ ...draft, password })}
          />
          {custom && (
            <Field
              label="IMAP server"
              placeholder="imap.example.com"
              value={draft.imapHost}
              onChange={(imapHost) => onDraft({ ...draft, imapHost })}
            />
          )}
          {custom && (
            <Field
              label="SMTP server"
              placeholder="smtp.example.com"
              value={draft.smtpHost}
              onChange={(smtpHost) => onDraft({ ...draft, smtpHost })}
            />
          )}
          <div className="sign-in-form-actions">
            <button type="button" className="graft-button" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="graft-button" data-tone="primary" disabled={!ready}>
              Test & Save
            </button>
          </div>
        </form>
      </li>
    </>
  );
}

/** `+ Connect inbox`: a preset fills the servers; Test & Save checks the login before keeping it. */
function ConnectRow({ onConnect }: { onConnect(change: SignInChange): void }): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const custom = draft.preset === "custom";
  const ready = Boolean(
    draft.address.includes("@") && draft.password && (!custom || draft.imapHost.trim()),
  );
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    onConnect({
      action: "inbox_connect",
      address: draft.address.trim(),
      password: draft.password,
      preset: draft.preset,
      ...(custom
        ? {
            imapHost: draft.imapHost.trim(),
            smtpHost: draft.smtpHost.trim() || draft.imapHost.trim(),
          }
        : {}),
    });
    setDraft(EMPTY);
    setOpen(false);
  };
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
      ready={ready}
      onDraft={setDraft}
      onCancel={() => setOpen(false)}
      onSubmit={submit}
    />
  );
}
