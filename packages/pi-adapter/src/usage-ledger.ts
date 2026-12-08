import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { spendFor } from "@graft/protocol";

// Model calls made outside a chat (site_mapper build and explore, watcher setup, page.act picks,
// extract) leave no chat session behind, so their tokens are written here, one line per call,
// next to the chat sessions. Spend tracking reads both, so a long mapper build is never missed.

export const TOOL_USAGE_FILE = "tool-usage.jsonl";

export interface ToolUsageLine {
  at: string;
  source: string;
  provider: string;
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** USD, from the provider when it says, else from the local price table. */
  cost?: number;
}

interface ReplyUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: { total?: number };
}

/** The ledger line for one reply, or undefined when the reply carried no token counts. */
export function usageLine(
  source: string,
  model: { provider: string; id: string },
  reply: unknown,
  at = new Date(),
): ToolUsageLine | undefined {
  const usage = (reply as { usage?: ReplyUsage } | undefined)?.usage;
  if (!usage || typeof usage !== "object") return undefined;
  const line: ToolUsageLine = {
    at: at.toISOString(),
    source,
    provider: model.provider,
    model: model.id,
    input: usage.input ?? 0,
    cacheRead: usage.cacheRead ?? 0,
    cacheWrite: usage.cacheWrite ?? 0,
    output: usage.output ?? 0,
  };
  if (typeof usage.cost?.total === "number") line.cost = usage.cost.total;
  else {
    const spend = spendFor(model.provider, model.id, {
      input: line.input,
      output: line.output,
      cacheRead: line.cacheRead,
      cacheWrite: line.cacheWrite,
    });
    if (spend.priced) line.cost = spend.usd;
  }
  return line;
}

/** Appends one reply's usage to the ledger. Never fails the call it measures. */
export async function recordToolUsage(
  directory: string,
  source: string,
  model: { provider: string; id: string },
  reply: unknown,
): Promise<void> {
  const line = usageLine(source, model, reply);
  if (!line) return;
  try {
    await mkdir(directory, { recursive: true });
    await appendFile(join(directory, TOOL_USAGE_FILE), JSON.stringify(line) + "\n", "utf8");
  } catch {
    // Metering is best effort: a full disk must not break the mapper build.
  }
}

/** Wraps a completion so its usage is recorded once it answers. */
export async function metered<T>(
  directory: string,
  source: string,
  model: { provider: string; id: string },
  call: Promise<T>,
): Promise<T> {
  const reply = await call;
  await recordToolUsage(directory, source, model, reply);
  return reply;
}
