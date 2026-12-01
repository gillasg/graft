import type { PiEntryDto, PiMessageDto } from "@graft/protocol";
import type { TranscriptRow } from "./transcript-model.js";
export function separatesToolBatch(message: PiMessageDto): boolean {
  return message.content.some(
    (block) => (block.type === "thinking" || block.type === "text") && Boolean(block.text.trim()),
  );
}
export function insertAssistantEntry(rows: TranscriptRow[], entry: PiEntryDto): void {
  const calls = entry.message?.content.filter((block) => block.type === "tool-call") ?? [];
  const index = rows.findIndex(
    (row) =>
      row.kind === "tool-group" &&
      row.group.steps.some((step) => calls.some((call) => call.toolCallId === step.toolCallId)),
  );
  rows.splice(index < 0 ? rows.length : index, 0, {
    kind: "entry",
    key: "entry:" + entry.entryId,
    entry,
  });
}

/** An assistant row that shows nothing once thinking is hidden: only thinking and tool calls. */
function thinkingOnly(row: TranscriptRow): boolean {
  if (row.kind !== "entry" && row.kind !== "transient") return false;
  const message = row.kind === "entry" ? row.entry.message : row.message;
  if (message?.role !== "assistant" || message.errorMessage || message.stopReason === "aborted")
    return false;
  return message.content.every(
    (block) =>
      block.type === "thinking" ||
      block.type === "tool-call" ||
      (block.type === "text" && !block.text.trim()),
  );
}

/**
 * With thinking hidden, the thinking that split two tool batches is invisible, so the batches
 * read as one: adjacent tool groups (and the hidden thinking between them) merge into one group.
 * With thinking shown, the rows are returned as they are.
 */
export function mergeHiddenThinking(
  rows: readonly TranscriptRow[],
  hideThinking: boolean,
): TranscriptRow[] {
  if (!hideThinking) return [...rows];
  const merged: TranscriptRow[] = [];
  let held: TranscriptRow[] = [];
  for (const row of rows) {
    const last = merged.at(-1);
    if (thinkingOnly(row) && last?.kind === "tool-group") {
      held.push(row);
      continue;
    }
    if (row.kind === "tool-group" && last?.kind === "tool-group") {
      merged[merged.length - 1] = {
        ...last,
        group: { ...last.group, steps: [...last.group.steps, ...row.group.steps] },
      };
      held = [];
      continue;
    }
    merged.push(...held, row);
    held = [];
  }
  merged.push(...held);
  return merged;
}
