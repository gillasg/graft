import { CoreWaitingRequestSchema } from "@graft/protocol";
import { WebSocket } from "ws";
import type { AttentionRuntime } from "./attention-runtime.js";

// `graft attention [list|resolve <id>]`: the "Waiting on you" queue over the local socket. Only
// the user's own CLI reaches it (an authenticated local client); no chat tool can answer for them.

export function handleWaitingMessage(
  socket: WebSocket,
  candidate: unknown,
  waiting: AttentionRuntime | undefined,
): boolean {
  const request = CoreWaitingRequestSchema.safeParse(candidate);
  if (!request.success) return false;
  const { requestId, action, id, answer } = request.data;
  const reply = (body: Record<string, unknown>) => {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ kind: "core.waiting.result", requestId, ...body }));
  };
  if (!waiting) {
    reply({ entries: [], error: "the waiting list is not running in this daemon" });
    return true;
  }
  waiting.sync();
  if (action === "resolve") {
    if (!id) reply({ entries: waiting.queue.list(), error: "INVALID_INPUT: resolve needs an id" });
    else {
      const resolved = waiting.resolve(id, answer ?? "done");
      reply({
        entries: waiting.queue.list(),
        resolved,
        ...(resolved ? {} : { error: `NOT_WAITING: nothing is waiting with id ${id}` }),
      });
    }
    return true;
  }
  reply({ entries: waiting.queue.list() });
  return true;
}
