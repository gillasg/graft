import { randomUUID } from "node:crypto";
import type { Api, AssistantMessage, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { chooseCompletionModel } from "./completion-model.js";
import { createGraftModelRuntime } from "./live-models.js";
import { metered } from "./usage-ledger.js";

// One plain completion with the model a new chat would use: the same runtime (auth.json and
// models.json, so custom providers work) and the same default as the model picker.

export interface CompletionOptions {
  sessionDirectory: string;
  agentDirectory: string | undefined;
  preferredInitialModel: { provider: string; id: string } | undefined;
}

/** What the caller asked for: "provider/model" and a thinking level, both optional. */
export interface CompletionChoice {
  model?: string;
  thinking?: string;
}

const THINKING = new Set(["minimal", "low", "medium", "high", "xhigh"]);

export async function defaultModel(
  options: CompletionOptions,
  choice: CompletionChoice,
): Promise<{ runtime: ModelRuntime; model: Model<Api> }> {
  const runtime = await createGraftModelRuntime({
    ...(options.agentDirectory ? { agentDirectory: options.agentDirectory } : {}),
  });
  const models = await runtime.getAvailable();
  const settings = SettingsManager.create(options.sessionDirectory, options.agentDirectory);
  const model = chooseCompletionModel(models, settings, choice, options.preferredInitialModel);
  return { runtime, model };
}

/** Earlier turns are folded into one request as a transcript, so every provider takes them. */
function transcript(messages: { role: string; content: string }[]): string {
  const last = messages.at(-1)?.content ?? "";
  const earlier = messages
    .slice(0, -1)
    .map((message) => `${message.role === "assistant" ? "You" : "User"}: ${message.content}`)
    .join("\n\n");
  return earlier ? `Conversation so far:\n\n${earlier}\n\nNow:\n\n${last}` : last;
}

function replyText(reply: AssistantMessage, name: string): string {
  if (reply.stopReason === "error" || reply.stopReason === "aborted")
    throw new Error(`${name}: ${reply.errorMessage ?? "the model failed"}`);
  const text = reply.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
  if (!text) throw new Error(`${name} returned no text`);
  return text;
}

export async function completeWithDefaultModel(
  options: CompletionOptions,
  system: string,
  messages: { role: string; content: string }[],
  choice: CompletionChoice = {},
): Promise<string> {
  const { runtime, model } = await defaultModel(options, choice);
  const reasoning =
    model.reasoning && choice.thinking && THINKING.has(choice.thinking)
      ? (choice.thinking as SimpleStreamOptions["reasoning"])
      : undefined;
  const reply = await metered(
    options.sessionDirectory,
    "completion",
    model,
    runtime.completeSimple(
      model,
      {
        systemPrompt: system,
        messages: [{ role: "user", content: transcript(messages), timestamp: Date.now() }],
      },
      // OpenCode Go routes by session and refuses requests without one.
      { ...(reasoning ? { reasoning } : {}), sessionId: randomUUID() },
    ),
  );
  return replyText(reply, `${model.provider}/${model.id}`);
}

/** The default model as site-to-api's model interface (for explore and other model features). */
export function siteToolModel(
  options: CompletionOptions,
): () => Promise<{ complete(context: unknown): Promise<never> }> {
  return async () => {
    const { runtime, model } = await defaultModel(options, {});
    const sessionId = randomUUID();
    return {
      complete: (context) =>
        metered(
          options.sessionDirectory,
          "site_mapper",
          model,
          runtime.completeSimple(model, context as never, { sessionId }),
        ) as never,
    };
  };
}

/**
 * The model page.observe / page.act use inside browser code: the default model with the least
 * thinking it takes, so picking an element costs one quick call. Loaded once per tool.
 */
export function fastToolModel(
  options: CompletionOptions,
): () => Promise<{ complete(context: unknown): Promise<never> }> {
  let loaded: ReturnType<typeof defaultModel> | undefined;
  return async () => {
    loaded ??= defaultModel(options, {});
    const { runtime, model } = await loaded.catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    const reasoning = model.reasoning ? ("minimal" as SimpleStreamOptions["reasoning"]) : undefined;
    return {
      complete: (context) =>
        metered(
          options.sessionDirectory,
          "page_model",
          model,
          runtime.completeSimple(model, context as never, {
            ...(reasoning ? { reasoning } : {}),
            sessionId: randomUUID(),
          }),
        ) as never,
    };
  };
}

/**
 * One tool-calling completion with the default model: the interface site-to-api, browser-crawl and
 * the CLI's AI commands expect, returned as the plain message the caller reads.
 */
export async function completeWithDefaultModelTools(
  options: CompletionOptions,
  context: {
    systemPrompt: string;
    messages: Record<string, unknown>[];
    tools: Record<string, unknown>[];
  },
): Promise<Record<string, unknown>> {
  const { runtime, model } = await defaultModel(options, {});
  const reply = await metered(
    options.sessionDirectory,
    "tool_completion",
    model,
    runtime.completeSimple(model, context as never, { sessionId: randomUUID() }),
  );
  return reply as unknown as Record<string, unknown>;
}
