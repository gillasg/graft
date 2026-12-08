import type { ReactElement } from "react";

// A typed preview of what an ask_user is about to send: a draft email, a post, a message, a form
// submit. The agent puts one structured block in the question's detail; the card shows the exact
// recipient, subject, body and action before the user approves, so nothing is sent blind.

export interface DraftPreview {
  kind:
    | "gmail-draft"
    | "x-tweet-draft"
    | "slack-message-draft"
    | "linkedin-message-draft"
    | "imessage-draft"
    | "calendar-event-draft"
    | "form-submit";
  /** The app or action in words: "Gmail", "Post on X". */
  app?: string;
  recipient?: string;
  subject?: string;
  body?: string;
  /** The button that sends it: "Send", "Post", "Submit". */
  action?: string;
  /** Extra rows, in order: a date, an amount, a channel. */
  fields?: readonly { label: string; value: string }[];
}

const START = "<graft-preview>";
const END = "</graft-preview>";
const KINDS = new Set([
  "gmail-draft",
  "x-tweet-draft",
  "slack-message-draft",
  "linkedin-message-draft",
  "imessage-draft",
  "calendar-event-draft",
  "form-submit",
]);

/** The question's words, and the preview block it carried, if any. */
export function parseDraftPreview(text: string): {
  text: string;
  preview?: DraftPreview;
} {
  const start = text.indexOf(START);
  const end = text.indexOf(END, start);
  if (start < 0 || end < 0) return { text };
  const raw = text.slice(start + START.length, end);
  const cleaned = (text.slice(0, start) + text.slice(end + END.length)).trim();
  const preview = parseBlock(raw);
  return preview ? { text: cleaned, preview } : { text: cleaned };
}

function parseBlock(raw: string): DraftPreview | undefined {
  let value: Partial<DraftPreview> & { kind?: unknown; fields?: unknown };
  try {
    value = JSON.parse(raw) as typeof value;
  } catch {
    return undefined;
  }
  if (typeof value.kind !== "string" || !KINDS.has(value.kind)) return undefined;
  const fields = fieldsOf(value.fields);
  return {
    kind: value.kind as DraftPreview["kind"],
    ...(typeof value.app === "string" ? { app: value.app } : {}),
    ...(typeof value.recipient === "string" ? { recipient: value.recipient } : {}),
    ...(typeof value.subject === "string" ? { subject: value.subject } : {}),
    ...(typeof value.body === "string" ? { body: value.body } : {}),
    ...(typeof value.action === "string" ? { action: value.action } : {}),
    ...(fields?.length ? { fields } : {}),
  };
}

function fieldsOf(value: unknown): { label: string; value: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields = value.filter(
    (item): item is { label: string; value: string } =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as { label?: unknown }).label === "string" &&
      typeof (item as { value?: unknown }).value === "string",
  );
  return fields.slice(0, 8);
}

const TITLES: Record<DraftPreview["kind"], string> = {
  "gmail-draft": "Email draft",
  "x-tweet-draft": "Post draft",
  "slack-message-draft": "Slack message",
  "linkedin-message-draft": "LinkedIn message",
  "imessage-draft": "iMessage",
  "calendar-event-draft": "Calendar event",
  "form-submit": "Form to submit",
};

export function DraftPreviewCard({ preview }: { preview: DraftPreview }): ReactElement {
  return (
    <section className="draft-preview" aria-label={TITLES[preview.kind]}>
      <header>
        <span className="draft-preview-title">{TITLES[preview.kind]}</span>
        {preview.app && <span className="draft-preview-app">{preview.app}</span>}
      </header>
      <dl>
        {preview.recipient && (
          <div>
            <dt>To</dt>
            <dd>{preview.recipient}</dd>
          </div>
        )}
        {preview.subject && (
          <div>
            <dt>Subject</dt>
            <dd>{preview.subject}</dd>
          </div>
        )}
        {preview.fields?.map((field) => (
          <div key={field.label}>
            <dt>{field.label}</dt>
            <dd>{field.value}</dd>
          </div>
        ))}
      </dl>
      {preview.body && <p className="draft-preview-body">{preview.body}</p>}
      {preview.action && (
        <p className="draft-preview-action">
          Approved with <strong>{preview.action}</strong>
        </p>
      )}
    </section>
  );
}
