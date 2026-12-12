import {
  PiBrowserContextRecordSchema,
  type DaemonUiRequest,
  type DaemonUiResponse,
  type PiBrowserContextRecord,
  type PiEntryDto,
  type PiModelCatalogDto,
  type PiSessionEventDto,
} from "@graft/protocol";
import { subscribeSavedChat } from "../chat-subscribe-client.js";
import type { UiClient } from "../ui-client-core.js";
import { connectPage, connectionErrorMessage } from "../ui-connection.js";
import { homeSites, type SiteRows } from "../site-facts.js";
import type { SummonTarget } from "./orb-target.js";

// The orb's line to the daemon: a catalog connection to start a chat, then a chat connection
// for that chat's event stream (the same grants the side panel and chat page use).

export interface OrbSessionListener {
  event(event: PiSessionEventDto): void;
  snapshot(entries: readonly PiEntryDto[], runState: string): void;
  closed(): void;
}

type CommandRequest = Extract<DaemonUiRequest, { kind: "command" }>;
type CompletedResult = Extract<DaemonUiResponse, { kind: "command.completed" }>["result"];

/** One catalog model, as the picker shows it (the catalog entry itself). */
export type OrbCatalogModel = PiModelCatalogDto["models"][number];

export class OrbSession {
  private catalog: UiClient | undefined;
  private chat: UiClient | undefined;
  private modelChoice: ReturnType<OrbSession["model"]> | undefined;
  /** The model and effort chosen in this box's picker; the next new chat starts with them. */
  private picked: { model: OrbCatalogModel; thinkingLevel: string } | undefined;
  chatId: string | undefined;

  constructor(
    private readonly tabId: number,
    private readonly listener: OrbSessionListener,
  ) {}

  async connect(): Promise<void> {
    const result = await connectPage({ kind: "catalog" });
    if (result.kind !== "connected") throw new Error(connectionErrorMessage(result.code));
    const client = result.client;
    this.catalog = client;
    // A daemon restart closes this line too: the next send connects again instead of writing to
    // a dead socket (the box then sat on "Thinking" and no chat started).
    client.socket.addEventListener(
      "close",
      () => {
        if (this.catalog === client) {
          this.catalog = undefined;
          this.modelChoice = undefined;
        }
      },
      { once: true },
    );
    // Chosen ahead, so sending does not wait for the model list.
    this.modelChoice = this.model();
    this.modelChoice.catch(() => (this.modelChoice = undefined));
  }

  /** Saved APIs and active watches per site, for the X-Ray strip. */
  sites(): Promise<SiteRows> {
    return homeSites(this.requireCatalog());
  }

  /** What the user pointed at rides with the message as structured context, never as text. */
  target: SummonTarget | undefined;

  /** Recent chats, for the orb's switcher. */
  async listChats(): Promise<{ chatId: string; title: string; updatedAt: string }[]> {
    const result = await command(this.requireCatalog(), {
      operation: "chat.list",
      payload: { limit: 50 },
    });
    return result.kind === "chat.listed"
      ? result.chats.map(({ chatId, title, updatedAt }) => ({ chatId, title, updatedAt }))
      : [];
  }

  /** The full model catalog, for the box's model and effort pickers. */
  async modelCatalog(): Promise<PiModelCatalogDto> {
    // Bounded: a daemon that keeps answering pings but never this (its model list stuck on a
    // provider call) held the box on "Thinking" for minutes with no chat and no error.
    const result = await command(
      this.requireCatalog(),
      { operation: "chat.model-catalog", payload: {} },
      MODEL_WAIT_MS,
    );
    if (result.kind !== "chat.model-catalog") throw new Error("Pi did not return its models.");
    return result.catalog;
  }

  async model(): Promise<{ model: { provider: string; id: string }; thinkingLevel: string }> {
    const catalog = await this.modelCatalog();
    return effectiveChoice(catalog, this.picked);
  }

  /** The picker chose: remembered here, so the next chat this box starts uses it at once. */
  selectModel(model: OrbCatalogModel, thinkingLevel?: string): void {
    this.picked = {
      model,
      thinkingLevel: thinkingLevel ?? model.defaultThinkingLevel,
    };
    this.modelChoice = Promise.resolve({
      model: { provider: model.provider, id: model.id },
      thinkingLevel: this.picked.thinkingLevel,
    });
  }

  /** The catalog with the choice a send would use now, in one fetch: for the box's pickers. */
  async catalogChoice(): Promise<{
    catalog: PiModelCatalogDto;
    model: OrbCatalogModel;
    thinkingLevel: string;
  }> {
    const catalog = await this.modelCatalog();
    const choice = effectiveChoice(catalog, this.picked);
    const entry = catalog.models.find(
      (item) => item.provider === choice.model.provider && item.id === choice.model.id,
    );
    if (!entry) throw new Error("Sign in to a model in Graft first.");
    return { catalog, model: entry, thinkingLevel: choice.thinkingLevel };
  }

  /** The picker chose an effort for the current model. */
  selectThinking(thinkingLevel: string): void {
    if (!this.picked) return;
    this.picked = { ...this.picked, thinkingLevel };
    this.modelChoice = Promise.resolve({
      model: { provider: this.picked.model.provider, id: this.picked.model.id },
      thinkingLevel,
    });
  }

  /**
   * Starts a new chat for this prompt with the chosen tabs (the orb's own, unless removed) as context. `created` runs as soon as
   * the chat exists, so the box can show it while the event stream connects.
   */
  async start(
    text: string,
    tabIds: readonly number[] = [this.tabId],
    created?: (chatId: string) => void,
  ): Promise<void> {
    await this.ensureCatalog();
    const [{ model, thinkingLevel }, ...captured] = await Promise.all([
      this.chooseModel(),
      ...tabIds.map((tabId) => this.page(tabId)),
    ]);
    const pages = captured
      .filter((page): page is PiBrowserContextRecord => Boolean(page))
      .map((page) => (page.target.tabId === this.tabId ? withTarget(page, this.target) : page));
    const result = await command(
      this.requireCatalog(),
      {
        operation: "chat.create",
        payload: {
          initialSubmit: {
            text,
            typedByUser: true,
            model,
            thinkingLevel,
            ...(pages.length ? { browserContexts: pages } : {}),
          },
        },
      },
      SEND_WAIT_MS,
    );
    if (result.kind !== "chat.created") throw new Error("The chat was not created.");
    this.chatId = result.chat.chatId;
    created?.(result.chat.chatId);
    await this.follow(result.chat.chatId);
  }

  /** The model chosen ahead, or a fresh pick when that one failed or never answered. */
  private async chooseModel(): ReturnType<OrbSession["model"]> {
    const ahead = this.modelChoice;
    if (ahead) {
      const chosen = await ahead.catch(() => undefined);
      if (chosen) return chosen;
      this.modelChoice = undefined;
    }
    return this.model();
  }

  /** Follows another chat (the switcher), or none (a new chat to compose). */
  async switchTo(chatId: string | undefined): Promise<void> {
    this.chat?.close();
    this.chat = undefined;
    this.chatId = chatId;
    if (chatId) await this.follow(chatId);
  }

  /** Sends the same prompt again in the same chat. */
  async again(text: string): Promise<void> {
    if (!this.chat || !this.chatId) return this.start(text);
    // A chat line that died under a stop (or a sleeping worker) is followed again first: a
    // prompt written to a closed socket was silently swallowed and no turn ever started.
    if (this.chat.socket.readyState !== WebSocket.OPEN) await this.reconnect();
    if (!this.chat) throw new Error("Graft is not connected.");
    const captured = await this.page();
    const page = captured ? withTarget(captured, this.target) : undefined;
    await command(
      this.chat,
      {
        operation: "chat.submit",
        payload: {
          chatId: this.chatId,
          text,
          typedByUser: true,
          ...(page ? { browserContexts: [page] } : {}),
        },
      },
      SEND_WAIT_MS,
    );
  }

  async stop(): Promise<void> {
    if (!this.chatId) return;
    if (this.chat?.socket.readyState !== WebSocket.OPEN) await this.reconnect();
    if (this.chat)
      await command(
        this.chat,
        { operation: "chat.stop", payload: { chatId: this.chatId } },
        STOP_WAIT_MS,
      );
  }

  /** Creates a routine in this chat through the routines system (the chat grant covers its own chat). */
  async createRoutine(routine: Record<string, unknown>): Promise<void> {
    if (!this.chat || !this.chatId) throw new Error("This run has no chat to watch from.");
    const result = await command(this.chat, {
      operation: "management.action",
      payload: { chatId: this.chatId, action: "create_routine", input: routine },
    });
    if (result.kind !== "management.snapshot") throw new Error("The routine was not saved.");
  }

  /** Marks the route or ability behind this run's answer as wrong, through the management grant. */
  async reportWrong(input: { site: string; quirk: string }): Promise<void> {
    if (!this.chat || !this.chatId) return;
    await command(this.chat, {
      operation: "management.action",
      payload: { chatId: this.chatId, action: "report_wrong", input },
    });
  }

  /** After the link dropped (the daemon restarted): connect again and follow the same chat, which
   * sends a fresh snapshot. */
  async reconnect(): Promise<void> {
    const chat = this.chat;
    this.chat = undefined;
    chat?.close();
    this.catalog?.close();
    await this.connect();
    if (this.chatId) await this.follow(this.chatId);
  }

  close(): void {
    this.catalog?.close();
    this.chat?.close();
  }

  private async follow(chatId: string): Promise<void> {
    const result = await connectPage({ kind: "chat", chatId });
    if (result.kind !== "connected") throw new Error(connectionErrorMessage(result.code));
    if (this.chatId !== chatId) return result.client.close();
    this.chat = result.client;
    const client = result.client;
    client.socket.addEventListener(
      "close",
      () => {
        if (this.chat === client) this.listener.closed();
      },
      { once: true },
    );
    const response = await subscribeSavedChat(client, chatId, undefined);
    if (response.kind !== "chat.snapshot" && response.kind !== "chat.resumed")
      throw new Error("Could not follow the chat.");
    if (response.kind === "chat.snapshot")
      this.listener.snapshot(response.snapshot.entries, response.snapshot.runState);
    client.subscribe((message) => {
      if (message.kind === "chat.event" && message.chatId === chatId && this.chatId === chatId)
        this.listener.event(message.event.event);
    });
  }

  /** A catalog line that is open, connecting again when the daemon restarted under it. */
  private async ensureCatalog(): Promise<void> {
    if (this.catalog?.socket.readyState === WebSocket.OPEN) return;
    this.catalog?.close();
    this.catalog = undefined;
    await this.connect();
  }

  private async page(tabId = this.tabId): Promise<PiBrowserContextRecord | undefined> {
    // The page is context, not the message: a capture that never answers (a busy or discarded
    // tab) sends the prompt without it rather than holding it on "Thinking".
    const raw: unknown = await withinMs(
      CAPTURE_WAIT_MS,
      chrome.runtime.sendMessage({ kind: "graft.native.capture-page", tabId }),
    ).catch(() => null);
    const parsed = PiBrowserContextRecordSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  }

  private requireCatalog(): UiClient {
    if (!this.catalog) throw new Error("Graft is not connected.");
    return this.catalog;
  }
}

/** The selection becomes the record's selected text; an element rides as `element`. */
export function withTarget(
  page: PiBrowserContextRecord,
  target: SummonTarget | undefined,
): PiBrowserContextRecord {
  if (!target) return page;
  if (target.selection)
    return { ...page, kind: "selection", selectedText: target.title.slice(0, 8000) };
  return { ...page, element: target.payload };
}

const CAPTURE_WAIT_MS = 4_000;
const SEND_WAIT_MS = 45_000;
const STOP_WAIT_MS = 10_000;
export const MODEL_WAIT_MS = 15_000;

/** The work's answer, or undefined once `ms` passed without one. */
export function withinMs<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => resolve(undefined), ms);
    work.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        globalThis.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function command(
  client: UiClient,
  request: Omit<CommandRequest, "kind" | "requestId">,
  timeoutMs?: number,
): Promise<CompletedResult> {
  const requestId = crypto.randomUUID();
  const after = client.send({ kind: "command", requestId, ...request } as CommandRequest);
  const response = await client.waitFor(
    (message) =>
      (message.kind === "command.completed" || message.kind === "command.failed") &&
      message.requestId === requestId,
    after,
    timeoutMs,
  );
  if (response.kind === "command.failed") throw new Error(response.message);
  if (response.kind !== "command.completed") throw new Error("Unexpected daemon response.");
  return response.result;
}

export function pickModel(catalog: PiModelCatalogDto): {
  model: { provider: string; id: string };
  thinkingLevel: string;
} {
  const chosen =
    catalog.models.find(
      (model) =>
        model.provider === catalog.defaultModel?.provider && model.id === catalog.defaultModel?.id,
    ) ?? catalog.models[0];
  if (!chosen) throw new Error("Sign in to a model in Graft first.");
  return {
    model: { provider: chosen.provider, id: chosen.id },
    thinkingLevel: chosen.defaultThinkingLevel,
  };
}

/** The choice a send uses: the picker's pick when it still exists in the catalog, else the default. */
export function effectiveChoice(
  catalog: PiModelCatalogDto,
  picked?: { model: OrbCatalogModel; thinkingLevel: string },
): { model: { provider: string; id: string }; thinkingLevel: string } {
  if (picked) {
    const stillThere = catalog.models.find(
      (model) => model.provider === picked.model.provider && model.id === picked.model.id,
    );
    if (stillThere) {
      const levels = stillThere.thinkingLevels;
      return {
        model: { provider: stillThere.provider, id: stillThere.id },
        thinkingLevel: levels.includes(picked.thinkingLevel)
          ? picked.thinkingLevel
          : stillThere.defaultThinkingLevel,
      };
    }
  }
  return pickModel(catalog);
}
