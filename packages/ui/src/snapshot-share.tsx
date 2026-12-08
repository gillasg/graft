import { useRef, useState, type ReactElement } from "react";
import { copyTextToClipboard } from "./clipboard.js";
import {
  downloadText,
  snapshotFileName,
  snapshotHtml,
  snapshotMarkdown,
  snapshotTurns,
} from "./chat-snapshot.js";
import type { TranscriptRow } from "./transcript-model.js";

/** Share a chat as a read-only file: a clean HTML page, or Markdown to paste. */
export function SnapshotShareButton({
  title,
  rows,
  disabled = false,
}: {
  title: string;
  rows: readonly TranscriptRow[];
  disabled?: boolean;
}): ReactElement | null {
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  if (snapshotTurns(rows).length === 0) return null;
  const toggle = (button: HTMLButtonElement): void => {
    const bounds = button.getBoundingClientRect();
    if (!menu.current) return;
    menu.current.style.left = `${Math.max(8, bounds.right - 220)}px`;
    menu.current.style.top = `${bounds.bottom + 6}px`;
    menu.current.togglePopover();
  };
  return (
    <>
      <button
        type="button"
        className="icon-button snapshot-share-trigger"
        aria-label="Share a read-only snapshot"
        title="Share a read-only snapshot"
        aria-expanded={open}
        disabled={disabled}
        onClick={(event) => toggle(event.currentTarget)}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <path
            d="M10 13V3m0 0L6.5 6.5M10 3l3.5 3.5M4 12v4h12v-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <div
        ref={menu}
        popover="auto"
        className="snapshot-share-menu"
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
      >
        <ShareActions title={title} rows={rows} note={note} setNote={setNote} />
      </div>
    </>
  );
}

function ShareActions({
  title,
  rows,
  note,
  setNote,
}: {
  title: string;
  rows: readonly TranscriptRow[];
  note: string;
  setNote(value: string): void;
}): ReactElement {
  const say = (text: string): void => {
    setNote(text);
    window.setTimeout(() => setNote(""), 2000);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => {
          downloadText(snapshotFileName(title, "html"), snapshotHtml(title, rows), "text/html");
          say("Saved");
        }}
      >
        Download HTML
      </button>
      <button
        type="button"
        onClick={() =>
          void copyTextToClipboard(snapshotMarkdown(title, rows)).then(
            () => say("Copied Markdown"),
            () => say("Copy failed"),
          )
        }
      >
        Copy Markdown
      </button>
      {note && (
        <p className="snapshot-share-note" role="status">
          {note}
        </p>
      )}
    </>
  );
}
