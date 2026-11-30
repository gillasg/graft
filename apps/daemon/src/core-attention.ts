import type { AttentionRuntime } from "./attention-runtime.js";
import { rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CoreAttentionSnapshotSchema,
  type CoreAttentionAlert,
  type CoreAttentionRequest,
} from "@graft/protocol";
import type { ChatId, PiMessageProjection, PiSessionEvent } from "@graft/domain";
import type { ChatService } from "./chat-service.js";

interface AttentionRecord {
  chatId: string;
  working: boolean;
  completionId: string | null;
  unread: boolean;
  notified: boolean;
}
const PROGRAM_ORIGINS = new Set<string>(["cli", "mcp", "agent", "companion"]);
// Every snapshot carries every record, and the browser answers each unread one with a claim, so
// the record count must not grow with history: hundreds of finished eval chats turned each
// presence ping into hundreds of claims and kept the daemon and the extension busy while idle.
const MAX_RECORDS = 200;

export class CoreAttention {
  /** Hand-offs waiting on the user ("Waiting on you", `graft attention`). */
  waiting: AttentionRuntime | undefined;
  private readonly records = new Map<string, AttentionRecord>();
  private readonly views = new Map<object, Map<string, { chatId: string; until: number }>>();
  private readonly listeners = new Set<() => void>();
  private readonly alertListeners = new Set<(alert: CoreAttentionAlert) => void>();
  private pending = Promise.resolve();
  private readonly path: string;
  private readonly unsubscribe: () => void;
  /** Questions each chat is waiting on the user for, by request id. */
  private readonly asks = new Map<string, Map<string, string>>();
  /** The last thing each chat said, for a notification that says what happened. */
  private readonly answers = new Map<string, string>();

  constructor(
    directory: string,
    private readonly service: ChatService,
  ) {
    this.path = join(directory, "core-attention.json");
    if (existsSync(this.path)) this.restore(service);
    this.unsubscribe = service.subscribeAllEvents((chatId, event) => this.observe(chatId, event));
  }
  private restore(service: ChatService): void {
    try {
      const saved: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (!Array.isArray(saved)) throw new Error("Invalid attention data");
      const chats = saved.map((item) => ({
        chatId: item.chatId,
        working: item.working,
        completionId: item.completionId,
        unread: item.unread,
      }));
      const parsed = CoreAttentionSnapshotSchema.parse({ kind: "core.attention.snapshot", chats });
      for (const [index, item] of parsed.chats.entries())
        if (service.getChat(item.chatId as ChatId))
          this.records.set(item.chatId, {
            ...item,
            working: false,
            notified: saved[index].notified === true,
          });
      this.prune();
    } catch {
      process.stderr.write("Core ignored invalid completion metadata; chats are preserved.\n");
    }
  }
  snapshot(): unknown {
    return {
      kind: "core.attention.snapshot",
      chats: [...this.records.values()].map(({ chatId, working, completionId, unread }) => ({
        chatId,
        working,
        completionId,
        unread,
        asking: [...(this.asks.get(chatId)?.values() ?? [])][0] ?? null,
      })),
    };
  }
  /** Chats whose run or hand-off is still open. An update waits for these. */
  workingCount(): number {
    let count = 0;
    for (const record of this.records.values()) if (record.working) count += 1;
    return count;
  }
  /** True while this chat's run is still open (`graft chats` shows it as running). */
  isWorking(chatId: string): boolean {
    return this.records.get(chatId)?.working === true;
  }
  /** Chats waiting on a person, even when the run itself is idle. */
  askingCount(): number {
    let count = 0;
    for (const asks of this.asks.values()) if (asks.size) count += 1;
    return count;
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Alerts go to every connected browser as they happen; they are not kept. */
  onAlert(listener: (alert: CoreAttentionAlert) => void): () => void {
    this.alertListeners.add(listener);
    return () => this.alertListeners.delete(listener);
  }
  alert(chatId: string, title: string, message: string): void {
    const alert: CoreAttentionAlert = {
      kind: "core.attention.alert",
      alertId: randomUUID(),
      chatId,
      title: title.slice(0, 120),
      message: message.slice(0, 300),
    };
    for (const listener of this.alertListeners) {
      try {
        listener(alert);
      } catch {
        process.stderr.write("Core attention alert listener failed.\n");
      }
    }
  }
  disconnect(owner: object): void {
    this.views.delete(owner);
  }
  async close(): Promise<void> {
    this.unsubscribe();
    this.listeners.clear();
    this.alertListeners.clear();
    await this.pending;
  }
  handle(owner: object, request: CoreAttentionRequest): unknown {
    if (request.kind === "core.attention.watch") return this.snapshot();
    const record = this.records.get(request.chatId);
    if (request.kind === "core.attention.read") {
      const views = this.views.get(owner) ?? new Map<string, { chatId: string; until: number }>();
      this.views.set(owner, views);
      if (request.visible)
        views.set(request.viewId, { chatId: request.chatId, until: Date.now() + 15000 });
      else views.delete(request.viewId);
      if (
        record &&
        request.visible &&
        record.completionId === request.completionId &&
        record.unread
      ) {
        record.unread = false;
        this.changed();
      }
      return this.snapshot();
    }
    return this.claim(record, request);
  }
  /** Unread and not yet announced, and started by the user (a program's chat reports to it). */
  private notifies(
    record: AttentionRecord | undefined,
    chatId: string,
    completionId: string,
  ): boolean {
    if (!record?.unread || record.notified || record.completionId !== completionId) return false;
    const origin = this.service.getChat(chatId as ChatId)?.origin;
    return !PROGRAM_ORIGINS.has(origin ?? "unknown");
  }
  private claim(
    record: AttentionRecord | undefined,
    request: Extract<CoreAttentionRequest, { kind: "core.attention.claim" }>,
  ): unknown {
    const granted = this.notifies(record, request.chatId, request.completionId);
    // A claim is decided once per completion: granted or not, the chat is never claimed again.
    if (record && !record.notified && record.completionId === request.completionId) {
      record.notified = true;
      if (granted) this.changed();
    }
    const title = this.service.getChat(request.chatId as ChatId)?.title;
    const summary = this.answers.get(request.chatId);
    return {
      kind: "core.attention.claimed",
      chatId: request.chatId,
      completionId: request.completionId,
      granted,
      ...(granted && title ? { title: title.slice(0, 120) } : {}),
      ...(granted && summary ? { summary } : {}),
    };
  }

  private observe(chatId: string, event: PiSessionEvent): void {
    if (event.kind === "message-end") this.noteAnswer(chatId, event.message);
    if (event.kind === "extension-ui-request" || event.kind === "extension-ui-resolved")
      return this.noteAsk(chatId, event);
    if (event.kind !== "run-state") return;
    const previous = this.records.get(chatId) ?? {
      chatId,
      working: false,
      completionId: null,
      unread: false,
      notified: false,
    };
    const working = event.state === "running-unconfirmed" || event.state === "needs_attention";
    if (previous.working && event.state === "idle") {
      previous.completionId = randomUUID();
      previous.unread = ![...this.views.values()]
        .flatMap((views) => [...views.values()])
        .some((view) => view.chatId === chatId && view.until > Date.now());
      previous.notified = false;
    }
    previous.working = working;
    this.records.delete(chatId); // re-insert: the map's order is oldest activity first
    this.records.set(chatId, previous);
    this.prune();
    this.changed();
  }
  /** A question opened or answered: the extension shows it on the orb in the user's tab. */
  private noteAsk(
    chatId: string,
    event: Extract<PiSessionEvent, { kind: "extension-ui-request" | "extension-ui-resolved" }>,
  ): void {
    const asks = this.asks.get(chatId) ?? new Map<string, string>();
    if (event.kind === "extension-ui-request")
      asks.set(event.request.requestId, event.request.title.slice(0, 200));
    else asks.delete(event.requestId);
    if (asks.size) this.asks.set(chatId, asks);
    else this.asks.delete(chatId);
    if (!this.records.has(chatId))
      this.records.set(chatId, {
        chatId,
        working: true,
        completionId: null,
        unread: false,
        notified: false,
      });
    this.changed();
  }

  /** "Price dropped to ₹2,999": the first sentence of the chat's latest reply. */
  private noteAnswer(chatId: string, message: PiMessageProjection): void {
    if (message.role !== "assistant") return;
    const text = message.content
      .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
      .join(" ")
      .replace(/[*_`#>]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return;
    const sentence = /^(.{12,}?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
    this.answers.set(chatId, sentence.length > 180 ? sentence.slice(0, 179) + "…" : sentence);
  }

  /** Drops the oldest finished records past MAX_RECORDS; working or asking chats stay. */
  private prune(): void {
    for (const chatId of this.records.keys()) {
      if (this.records.size <= MAX_RECORDS) return;
      const record = this.records.get(chatId);
      if (record?.working || this.asks.get(chatId)?.size) continue;
      this.records.delete(chatId);
    }
  }

  private changed(): void {
    const saved = JSON.stringify([...this.records.values()]);
    this.pending = this.pending
      .then(async () => {
        await writeFile(this.path + ".tmp", saved, { mode: 0o600 });
        await rename(this.path + ".tmp", this.path);
      })
      .catch(() => {
        process.stderr.write("Core attention persistence failed.\n");
      });
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        process.stderr.write("Core attention listener disconnected.\n");
      }
    }
  }
}
