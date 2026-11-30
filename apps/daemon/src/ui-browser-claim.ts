import type { DaemonUiRequest } from "@graft/protocol";

/** UI commands that put the user's words into an existing chat. */
const PROMPT_OPERATIONS = new Set([
  "chat.submit",
  "chat.queue",
  "chat.queue-edit",
  "chat.image",
  "chat.attach-browser-context",
]);

/**
 * The chat a UI request types into, if any. A profile's cursor box or side panel only talks to
 * its own browser, so that chat is claimed for that browser and its browser code never meets
 * AMBIGUOUS_BROWSER when several Chromes are connected.
 */
export function promptedChatId(request: DaemonUiRequest): string | undefined {
  if (request.kind !== "command" || !PROMPT_OPERATIONS.has(request.operation)) return undefined;
  const payload = request.payload as { chatId?: unknown };
  return typeof payload.chatId === "string" ? payload.chatId : undefined;
}
