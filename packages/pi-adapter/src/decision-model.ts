import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierResult,
} from "@earendil-works/pi-ai";
import type { InlineExtension, UsageRecord } from "@earendil-works/pi-coding-agent";
import { createGraftModelRuntime } from "./live-models.js";
import { recordToolUsage } from "./usage-ledger.js";

// Closed-set questions (yes/no, one of a few choices, a 1-5 score) go to a decision model through
// Pi's `classify()`: one fast call that returns probabilities instead of prose. Sweeps, watchers
// and gate checks use it. The model is the one picked on the Models page (Pi's settings.json keys
// `decisionProvider` / `decisionModel`), else the first connected one from DECISION_MODELS.
// Every call is written to the spend ledger, and counted in the chat it ran for.

type AnyClassifier = ClassifierModel<ClassifierApi>;

/** Preferred decision models, best first: a Go subscription, then API-key routes, then free. */
export const DECISION_MODELS: readonly { provider: string; id: string }[] = [
  { provider: "opencode-go", id: "gemini-decision-1" },
  { provider: "opencode", id: "gemini-decision-1" },
  { provider: "openrouter", id: "gemini-decision-1" },
  { provider: "vercel-ai-gateway", id: "gemini-decision-1" },
  { provider: "opencode", id: "jev-1.13-free" },
];

export interface DecisionOptions {
  sessionDirectory: string;
  agentDirectory: string | undefined;
  /** The chat this check runs for: its usage is added to that chat's spend too. */
  sessionId?: string;
  signal?: AbortSignal;
}

/** The decision model to use from the connected ones, or undefined when none is connected. */
export function chooseDecisionModel<T extends { provider: string; id: string }>(
  available: readonly T[],
  stored: { provider: string; model: string } | undefined,
): T | undefined {
  const find = (provider: string, id: string) =>
    available.find((model) => model.provider === provider && model.id === id);
  const picked = stored ? find(stored.provider, stored.model) : undefined;
  if (picked) return picked;
  for (const wanted of DECISION_MODELS) {
    const model = find(wanted.provider, wanted.id);
    if (model) return model;
  }
  return available[0];
}

/** The decision model saved on the Models page, if any. */
export async function storedDecisionModel(
  agentDirectory: string | undefined,
): Promise<{ provider: string; model: string } | undefined> {
  if (!agentDirectory) return undefined;
  try {
    const settings = JSON.parse(await readFile(join(agentDirectory, "settings.json"), "utf8")) as {
      decisionProvider?: unknown;
      decisionModel?: unknown;
    };
    return typeof settings.decisionProvider === "string" &&
      typeof settings.decisionModel === "string"
      ? { provider: settings.decisionProvider, model: settings.decisionModel }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Answers `context.questions` with the decision model. Never rejects on a model error. */
export async function classifyDecision(
  options: DecisionOptions,
  context: ClassifierContext,
): Promise<ClassifierResult> {
  const runtime = await createGraftModelRuntime({
    ...(options.agentDirectory ? { agentDirectory: options.agentDirectory } : {}),
  });
  const available = (await runtime.getAvailableOfType("classifier")) as readonly AnyClassifier[];
  const model = chooseDecisionModel(available, await storedDecisionModel(options.agentDirectory));
  if (!model)
    throw new Error(
      "No decision model is connected. Sign in to OpenCode Go or OpenCode on the Models page.",
    );
  const result = await runtime.classify(model, context, {
    sessionId: options.sessionId ?? randomUUID(),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  await recordDecisionUsage(options, model, result);
  return result;
}

export async function recordDecisionUsage(
  options: Pick<DecisionOptions, "sessionDirectory" | "sessionId">,
  model: { provider: string; id: string },
  result: Pick<ClassifierResult, "usage">,
): Promise<void> {
  await recordToolUsage(options.sessionDirectory, "decision", model, result);
  const append = options.sessionId ? sessionUsage.get(options.sessionId) : undefined;
  if (append && result.usage)
    append({ kind: "decision", provider: model.provider, model: model.id, usage: result.usage });
}

/** Each open chat's `pi.appendUsage`, so a check made for it counts in its spend. */
const sessionUsage = new Map<string, (record: UsageRecord) => void>();

export function decisionUsage(): InlineExtension {
  return {
    name: "decision-usage",
    factory: (pi) => {
      let id: string | undefined;
      pi.on("session_start", (_event, ctx) => {
        id = ctx.sessionManager.getSessionId();
        sessionUsage.set(id, (record) => pi.appendUsage(record));
      });
      pi.on("session_shutdown", () => {
        if (id) sessionUsage.delete(id);
      });
    },
  };
}
