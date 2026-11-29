import { useState, type FormEvent, type ReactElement } from "react";
import { Field } from "./agent-password-manager.js";
import { ConnectRow } from "./agent-inbox-connect.js";
import { ActionRow, SettingsGroup, ValueRow } from "./settings-list.js";
import {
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
// one of three permissions the daemon enforces. The App Password or OAuth tokens go straight to the
// keychain.

export function AgentInboxSettings(props: {
  state: SignInState | null;
  onChange(change: SignInChange): void;
}): ReactElement {
  const inboxes = props.state?.inboxes ?? [];
  return (
    <>
      <SettingsGroup
        title="Agent Inbox"
        footer="Graft talks to your mail server directly from this computer; no Graft server is involved. Sign in with Google or Microsoft, or use an App Password, never your main password."
      >
        {inboxes.map((inbox) => (
          <InboxRow key={inbox.address} inbox={inbox} onChange={props.onChange} />
        ))}
        {props.state?.keychain.available ? (
          <ConnectRow state={props.state} onConnect={props.onChange} />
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
        detail={`${tierLabel(inbox.tier)} · ${inbox.auth === "oauth" ? "OAuth" : "App Password"} · ${inbox.imapHost}`}
        {...(status.tone ? { tone: status.tone } : {})}
      />
      <ActionRow
        label="Check the connection"
        action="Test"
        onClick={() => onChange({ action: "inbox_test", address: inbox.address })}
      />
      <ActionRow
        label="Disconnect"
        detail="Its sign-in leaves the keychain"
        action="Disconnect"
        onClick={() => onChange({ action: "inbox_disconnect", address: inbox.address })}
      />
    </>
  );
}

/** The three permissions as one native list; turning on Full permissions asks once. */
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
        <AllowSending
          onCancel={() => setPending(null)}
          onAllow={() => {
            setPending(null);
            onChange({ action: "inbox_configure", address: inbox.address, tier: "full" });
          }}
        />
      )}
      {inbox.tier !== "otp_verification" && <SenderLists inbox={inbox} onChange={onChange} />}
    </SettingsGroup>
  );
}

/** The one-time go-ahead for Full permissions: after it, sends need no per-message prompt. */
function AllowSending({ onCancel, onAllow }: { onCancel(): void; onAllow(): void }): ReactElement {
  return (
    <li className="settings-row sign-in-confirm">
      <div>
        <span className="settings-row-text">
          <span>Allow Graft to send email from this inbox?</span>
          <small>
            Graft can then send email on its own, without asking you about each message.
          </small>
        </span>
        <button type="button" className="graft-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ink-amber-glass" onClick={onAllow}>
          Allow sending
        </button>
      </div>
    </li>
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
