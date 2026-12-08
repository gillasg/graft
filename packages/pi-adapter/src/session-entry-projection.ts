import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PiEntryCategory, PiEntryProjection, PiMessageProjection } from "@graft/domain";
import { projectRoutineSettlement, PI_ROUTINE_SETTLEMENT_TYPE } from "./pi-routine.js";
import { projectCustomMessage, projectMessage } from "./pi-message-projection.js";
import type { SignInCodes } from "./sign-in-codes.js";
import { usageLine } from "./usage-ledger.js";

export function toEntryProjection(entry: SessionEntry, codes?: SignInCodes): PiEntryProjection {
  const category = categoryOf(entry);
  let message: PiMessageProjection | null = null;
  if (entry.type === "message") message = projectMessage(entry.message, codes);
  if (entry.type === "custom_message")
    message = projectCustomMessage(entry.customType, entry.details);
  if (entry.type === "custom")
    message = projectRoutineSettlement(entry.customType, entry.data) ?? null;
  const side =
    entry.type === "usage"
      ? usageLine(entry.kind, { provider: entry.provider, id: entry.model }, entry)?.cost
      : undefined;
  return {
    entryId: entry.id,
    parentEntryId: entry.parentId,
    category,
    timestamp: entry.timestamp,
    message,
    ...(side ? { sideSpendUsd: side } : {}),
  };
}

function categoryOf(entry: SessionEntry): PiEntryCategory {
  if (entry.type === "message" || entry.type === "custom_message") return "message";
  if (entry.type === "custom" && entry.customType === PI_ROUTINE_SETTLEMENT_TYPE) return "message";
  if (
    entry.type === "session_info" ||
    entry.type === "model_change" ||
    entry.type === "thinking_level_change"
  )
    return "metadata";
  if (entry.type === "branch_summary" || entry.type === "compaction") return "branch";
  return "other";
}
