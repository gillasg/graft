/** One line per automation for `graft automation list`, with its last run and error. */
export function routineLine(value: unknown): string {
  const routine = value as {
    routineId?: string;
    title?: string;
    enabled?: boolean;
    nextDueAt?: string | null;
    chatId?: string;
    deleted?: boolean;
    runId?: string;
    queuedAt?: string;
    lastRun?: { state?: string; at?: string; error?: string };
  };
  if (routine.deleted) return `Deleted ${routine.routineId}`;
  if (routine.runId && routine.queuedAt)
    return `Queued ${routine.routineId}: run ${routine.runId} starts within ~10s (${routine.queuedAt})`;
  const state = routine.enabled === false ? "paused" : "active";
  const next = routine.nextDueAt ? ` · next ${routine.nextDueAt}` : "";
  const last = routine.lastRun
    ? ` · last ${routine.lastRun.state ?? "?"} ${routine.lastRun.at ?? ""}${routine.lastRun.error ? `: ${routine.lastRun.error.slice(0, 160)}` : ""}`
    : "";
  return `${routine.routineId}  ${state}  ${routine.title ?? ""}  (chat ${routine.chatId ?? "?"}${next}${last})`;
}

export interface FailingRoutine {
  routineId: string;
  title: string;
  lastRun: { state: string; at: string; error?: string };
}

/** `graft attention` lines for automations whose last run failed. */
export function failingLine(routine: FailingRoutine): string {
  const error = routine.lastRun.error ? `: ${routine.lastRun.error.slice(0, 160)}` : "";
  return `${routine.routineId} · automation "${routine.title}" ${routine.lastRun.state}${error} · ${routine.lastRun.at} · graft automation run ${routine.routineId}`;
}

export interface ListedChat {
  chatId: string;
  title: string;
  origin?: string;
  status?: string;
  running?: boolean;
  waiting?: { message: string };
}

/** A chat with a run in flight reads "running" (or "waiting" on a hand-off), never "ready". */
export function withLiveStatus(chat: ListedChat): ListedChat {
  if (chat.waiting) return { ...chat, status: "waiting" };
  if (chat.running) return { ...chat, status: "running" };
  return chat;
}

export function chatLine(chat: ListedChat): string {
  const live =
    chat.status === "waiting"
      ? `  [waiting on you: ${chat.waiting?.message || "hand-off"}]`
      : chat.status === "running"
        ? "  [running]"
        : "";
  return `${chat.chatId}  ${chat.origin ?? "unknown"}  ${chat.title}${live}`;
}
