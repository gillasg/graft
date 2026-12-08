import type { TranscriptRow } from "./transcript-model.js";
import { blockText } from "./transcript-content.js";

// A chat as one file a person can read without Graft: Markdown to paste, or a self-contained
// read-only HTML page to send. Tool steps and thinking stay out; the conversation is the point.

export interface SnapshotTurn {
  role: "user" | "assistant";
  text: string;
  at?: string;
}

export function snapshotTurns(rows: readonly TranscriptRow[]): SnapshotTurn[] {
  const turns: SnapshotTurn[] = [];
  for (const row of rows) {
    if (row.kind !== "entry") continue;
    const message = row.entry.message;
    if (!message) continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = message.content
      .filter((block) => block.type === "text" || block.type === "thinking")
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("")
      .trim();
    if (!text) continue;
    turns.push({ role: message.role, text, at: row.entry.timestamp });
  }
  return turns;
}

export function snapshotMarkdown(title: string, rows: readonly TranscriptRow[]): string {
  const turns = snapshotTurns(rows);
  const lines = [`# ${title || "Graft chat"}`, "", `_Shared ${new Date().toISOString()}_`, ""];
  for (const turn of turns) {
    lines.push(`**${turn.role === "user" ? "You" : "Graft"}**`, "", turn.text, "");
  }
  return lines.join("\n").trimEnd() + "\n";
}

/** A standalone HTML file: one column, system type, no scripts, nothing to click. */
export function snapshotHtml(title: string, rows: readonly TranscriptRow[]): string {
  const turns = snapshotTurns(rows);
  const safeTitle = escapeHtml(title || "Graft chat");
  const body = turns
    .map(
      (turn) =>
        `<section class="turn ${turn.role}"><h2>${turn.role === "user" ? "You" : "Graft"}</h2>` +
        `<p>${escapeHtml(turn.text)
          .replace(/\n{2,}/g, "</p><p>")
          .replace(/\n/g, "<br>")}</p></section>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${safeTitle}</title>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#1b1d1a;--muted:#6b6f68;--line:#e3e4e0}
@media (prefers-color-scheme:dark){:root{--bg:#0b0c0b;--fg:#e8e9e5;--muted:#8d918a;--line:#242623}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:680px;margin:0 auto;padding:56px 24px 80px}
h1{font-size:24px;font-weight:600;margin:0 0 4px;letter-spacing:-0.01em}
.meta{color:var(--muted);font-size:13px;margin:0 0 40px}
.turn{padding:18px 0;border-top:1px solid var(--line)}
.turn h2{font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:var(--muted);margin:0 0 8px}
.turn p{margin:0 0 10px;white-space:normal;overflow-wrap:anywhere}
.turn p:last-child{margin-bottom:0}
.turn.user h2{color:var(--fg)}
</style></head>
<body><main><h1>${safeTitle}</h1><p class="meta">Shared ${new Date().toISOString()}</p>
${body}
</main></body></html>`;
}

export function snapshotFileName(title: string, ext: "md" | "html"): string {
  const base = (title || "graft-chat")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "graft-chat"}.${ext}`;
}

export function downloadText(name: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** `blockText` is re-exported for callers that need one block's words. */
export { blockText };
