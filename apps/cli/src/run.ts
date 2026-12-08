import type { GraftClient, AttentionChat } from "./client.js";
import { summarize, type ChatResult } from "./results.js";

// Runs tasks as real Graft chats, a batch at a time. Each chat opens as a background tab in the
// connected Chrome, quiet or not: a chat can stop to ask the user (a hand-off, a question), and
// the user can only answer one they can find. It finishes when Core reports it idle.
export interface RunOptions {
  parallel: number;
  quiet: boolean;
  /** What started these chats: the CLI's own run, or an outside MCP agent's. */
  origin: "cli" | "mcp" | "agent";
  /** --title: the chat's title (numbered in a batch); else the start of the prompt. */
  title?: string;
  /** --agent: the outside agent that asked, named in the chat's title. */
  agent?: string;
  /** Type each prompt into its chat's composer on camera before sending it (screen recordings). */
  typed?: boolean;
  /** The named browser (`graft browsers`) each chat opens and runs in; else any connected one. */
  browser?: string;
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  timeoutMs: number;
  /** Limits per chat: steps, minutes and cost, then one last turn to deliver. */
  budget?: { maxSteps?: number; maxMinutes?: number; maxCost?: number };
  onProgress?: (line: string) => void;
  onStarted?: (index: number, chatId: string) => void;
}

interface Selection {
  model: { provider: string; id: string };
  thinkingLevel: string;
}

export async function runTasks(
  client: GraftClient,
  prompts: string[],
  options: RunOptions,
): Promise<ChatResult[]> {
  const selection = await chooseModel(client, options);
  const results: ChatResult[] = new Array<ChatResult>(prompts.length);
  let next = 0;
  const worker = async () => {
    while (next < prompts.length) {
      const index = next++;
      results[index] = await runOne(client, prompts[index] ?? "", selection, options, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.parallel, prompts.length) }, worker));
  return results;
}

export async function chooseModel(
  client: GraftClient,
  options: Pick<RunOptions, "model" | "thinkingLevel">,
): Promise<Selection> {
  const result = await client.command("chat.model-catalog", {});
  const catalog = result.catalog as {
    defaultModel: { provider: string; id: string } | null;
    models: {
      provider: string;
      id: string;
      defaultThinkingLevel: string;
      thinkingLevels: string[];
    }[];
  };
  const wanted = options.model ?? catalog.defaultModel;
  const model = catalog.models.find(
    (item) => item.provider === wanted?.provider && item.id === wanted.id,
  );
  if (!model) {
    const problem = wanted
      ? `${wanted.provider}/${wanted.id} isn't available.`
      : "Pi has no default model.";
    const hint = wanted
      ? `Sign in to ${wanted.provider} again from the model picker ("Add or manage models…").`
      : 'Pass --model provider/id or sign in from the model picker ("Add or manage models…").';
    throw new Error(`${problem} ${hint}`);
  }
  const thinkingLevel = options.thinkingLevel ?? model.defaultThinkingLevel;
  if (!model.thinkingLevels.includes(thinkingLevel))
    throw new Error(`Thinking level ${thinkingLevel} is not offered by ${model.id}.`);
  return { model: { provider: model.provider, id: model.id }, thinkingLevel };
}

async function runOne(
  client: GraftClient,
  prompt: string,
  selection: Selection,
  options: RunOptions,
  index: number,
): Promise<ChatResult> {
  const started = Date.now();
  const finished = waitForIdle(client, options.timeoutMs);
  const created = await client.command("chat.create", {
    title: chatTitle(prompt, options, index),
    origin: options.origin,
  });
  const chatId = String((created.chat as { chatId: string }).chatId);
  finished.track(chatId);
  options.onStarted?.(index, chatId);
  if (options.browser) await client.pinChat(chatId, options.browser);
  if (options.typed) {
    const typed = await client.openTypedChat(chatId, prompt);
    if (!typed.typed)
      options.onProgress?.(
        `[${index + 1}] could not type the prompt on camera: ${typed.error ?? "no browser"}`,
      );
  } else await client.openChat(chatId);
  options.onProgress?.(`[${index + 1}] started ${chatId}`);
  // The daemon submits it directly, so a tab that has not loaded yet cannot hold it up.
  await client.submit(chatId, prompt, selection, options.budget);
  const outcome = await finished.done;
  const view = await client.command("chat.get", { chatId });
  const result = summarize(chatId, prompt, view.snapshot, Date.now() - started, outcome);
  options.onProgress?.(`[${index + 1}] ${result.status} in ${Math.round(result.seconds)}s`);
  return result;
}

/** A chat's answer and trace as it stands now. */
export async function inspect(client: GraftClient, chatId: string): Promise<ChatResult> {
  const view = await client.command("chat.get", { chatId });
  return summarize(chatId, "", view.snapshot, 0, "finished");
}

// Core's attention feed reports each chat's working flag; a chat is done once it has been seen
// working and then stops, or it times out.
function waitForIdle(
  client: GraftClient,
  timeoutMs: number,
): { track(chatId: string): void; done: Promise<"finished" | "timeout"> } {
  let chatId: string | undefined;
  let seenWorking = false;
  let resolveDone: (value: "finished" | "timeout") => void = () => undefined;
  const done = new Promise<"finished" | "timeout">((resolve) => (resolveDone = resolve));
  const timer = setTimeout(() => finish("timeout"), timeoutMs);
  const stop = client.onAttention((chats: AttentionChat[]) => {
    const chat = chats.find((item) => item.chatId === chatId);
    if (!chat) return;
    if (chat.working) seenWorking = true;
    else if (seenWorking || chat.completionId) finish("finished");
  });
  function finish(value: "finished" | "timeout") {
    clearTimeout(timer);
    stop();
    resolveDone(value);
  }
  return { track: (id) => (chatId = id), done };
}

/** The chat's title: --title (numbered after the first) or the prompt, with --agent in front. */
export function chatTitle(
  prompt: string,
  options: Pick<RunOptions, "title" | "agent">,
  index: number,
): string {
  const base = options.title ? (index ? `${options.title} (${index + 1})` : options.title) : prompt;
  const named = options.agent ? `[${options.agent}] ${base}` : base;
  return named.trim().slice(0, 80) || "Task";
}
