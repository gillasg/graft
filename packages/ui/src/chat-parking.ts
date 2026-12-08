// A parked chat is one the user set aside mid-run: the run stops, the chat stays in the list as
// Parked, and Resume sends the same request again hours later. The note lives in this browser
// (the chat itself stays in the daemon), so parking costs no server state.

const KEY = "graftParkedChats";
/** Fired whenever a chat is parked or resumed, so every open Graft surface repaints. */
export const PARKED_EVENT = "graft.chats.parked";

export interface ParkedChat {
  chatId: string;
  title: string;
  /** The user message to send again on Resume. */
  prompt: string;
  at: string;
}

export function parkedChats(): Record<string, ParkedChat> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, ParkedChat> = {};
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      const item = value as Partial<ParkedChat> | null;
      if (!item || typeof item.prompt !== "string" || typeof item.title !== "string") continue;
      out[id] = {
        chatId: id,
        title: item.title,
        prompt: item.prompt,
        at: typeof item.at === "string" ? item.at : new Date().toISOString(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function parkedChat(chatId: string): ParkedChat | undefined {
  return parkedChats()[chatId];
}

export function parkChat(chatId: string, title: string, prompt: string): void {
  const all = parkedChats();
  all[chatId] = { chatId, title, prompt: prompt.slice(0, 20_000), at: new Date().toISOString() };
  write(all);
}

export function unparkChat(chatId: string): void {
  const all = parkedChats();
  if (!(chatId in all)) return;
  delete all[chatId];
  write(all);
}

function write(all: Record<string, ParkedChat>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* A private window may refuse storage; parking then lasts this page only. */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PARKED_EVENT));
}
