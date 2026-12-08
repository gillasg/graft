import { useEffect, useState, type ReactElement } from "react";
import type { PiEntryDto, PiMessageDto } from "@graft/protocol";
import { copyTextToClipboard } from "./clipboard.js";

export interface MessageActionProps {
  message: PiMessageDto | null;
  entry?: PiEntryDto | undefined;
  onEditEntry?: ((entryId: string) => Promise<void> | void) | undefined;
  onBranchEntry?: ((entryId: string) => Promise<void> | void) | undefined;
  actionsDisabled: boolean;
  text: string;
}

export function MessageActions(props: MessageActionProps): ReactElement {
  const isUser = props.message?.role === "user";
  return (
    <div className={`message-actions ${isUser ? "for-user" : "for-assistant"}`}>
      {isUser ? <MessageTime entry={props.entry} /> : null}
      <CopyAction text={props.text} isUser={isUser} />
      <RoleAction props={props} isUser={isUser} />
    </div>
  );
}

/**
 * The hovering Copy at the end of an assistant response and, directly after it, Branch: this
 * response forks the chat into a new one, so two ways of going on can be tried side by side.
 */
export function InlineCopyAction({
  text,
  entryId,
  onBranch,
  disabled = false,
}: {
  text: string;
  entryId?: string | undefined;
  onBranch?: ((entryId: string) => Promise<void> | void) | undefined;
  disabled?: boolean;
}): ReactElement | null {
  if (!text.trim()) return null;
  return (
    <span className="inline-copy-anchor">
      <CopyAction text={text} isUser={false} inline />
      {entryId && onBranch && (
        <EntryAction kind="branch" entryId={entryId} action={onBranch} disabled={disabled} inline />
      )}
    </span>
  );
}

/** Edit for a user message. */
function RoleAction({
  props,
  isUser,
}: {
  props: MessageActionProps;
  isUser: boolean;
}): ReactElement | null {
  if (!isUser || !props.entry || !props.onEditEntry) return null;
  return (
    <EntryAction
      kind="edit"
      entryId={props.entry.entryId}
      action={props.onEditEntry}
      disabled={props.actionsDisabled}
    />
  );
}

function CopyAction({
  text,
  isUser,
  inline = false,
}: {
  text: string;
  isUser: boolean;
  inline?: boolean;
}): ReactElement | null {
  const [state, setState] = useState<"Copy" | "Copied" | "Copy failed">("Copy");
  useEffect(() => {
    if (state === "Copy") return undefined;
    const timer = window.setTimeout(() => setState("Copy"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  if (!text.trim()) return null;
  const copy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(text.trim());
      setState("Copied");
    } catch {
      setState("Copy failed");
    }
  };
  return (
    <button
      type="button"
      className={inline ? "message-copy inline-copy" : "message-copy"}
      aria-label={`Copy ${isUser ? "user" : "assistant"} message`}
      title={state === "Copy" ? "Copy" : state}
      onClick={() => void copy()}
    >
      {copyBody(state, inline)}
    </button>
  );
}

function copyBody(state: "Copy" | "Copied" | "Copy failed", inline: boolean): ReactElement {
  if (state === "Copy") return <CopyIcon />;
  if (inline) return state === "Copied" ? <CheckIcon /> : <CopyIcon />;
  return <span className="message-copy-state">{state}</span>;
}

function CopyIcon(): ReactElement {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="7" y="6" width="9" height="11" rx="1.5" />
      <path d="M13 6V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v9A1.5 1.5 0 0 0 4.5 15H7" />
    </svg>
  );
}

function CheckIcon(): ReactElement {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m4.5 10.5 3.5 3.5 7.5-8" />
    </svg>
  );
}

function EntryAction({
  kind,
  entryId,
  action,
  disabled,
  inline = false,
}: {
  kind: "edit" | "branch";
  entryId: string;
  action(entryId: string): Promise<void> | void;
  disabled: boolean;
  inline?: boolean;
}): ReactElement {
  const [pending, setPending] = useState(false);
  const run = async (): Promise<void> => {
    if (pending || disabled) return;
    setPending(true);
    try {
      await action(entryId);
    } finally {
      setPending(false);
    }
  };
  const label = actionLabel(kind);
  const pendingLabel = kind === "edit" ? "Editing…" : "Branching…";
  return (
    <button
      type="button"
      className={`message-action-link message-${kind}${inline ? " inline-branch" : ""}`}
      aria-label={actionAria(kind)}
      disabled={disabled || pending}
      title={disabled ? `Wait for Pi to finish before ${label.toLowerCase()}.` : label}
      onClick={() => void run()}
    >
      {pending && !inline ? (
        pendingLabel
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {kind === "edit" ? (
            <path d="m13 3 4 4-9 9H4v-4zM11 5l4 4" />
          ) : (
            <path d="M10 17V9m0 0L4 3m6 6 6-6M4 3v4m0-4h4m8 0v4m0-4h-4" />
          )}
        </svg>
      )}
    </button>
  );
}

function actionLabel(kind: "edit" | "branch"): string {
  return kind === "edit" ? "Edit" : "Branch";
}

function actionAria(kind: "edit" | "branch"): string {
  return kind === "edit" ? "Edit message" : "Branch this chat from here";
}

function MessageTime({ entry }: { entry?: PiEntryDto | undefined }): ReactElement | null {
  if (!entry) return null;
  const timestamp = new Date(entry.timestamp);
  if (!Number.isFinite(timestamp.valueOf())) return null;
  const formatted = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(timestamp);
  const full = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(timestamp);
  return (
    <time className="message-time" dateTime={timestamp.toISOString()} title={full}>
      {formatted}
    </time>
  );
}
