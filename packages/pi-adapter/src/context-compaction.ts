import type { InlineExtension } from "@earendil-works/pi-coding-agent";

// Three tiers of keeping a long chat inside the model's context, cheapest first:
//
// 1. Micro-compact (every request, no model call): old, oversized tool results are cut to a short
//    head. Providers cache the request prefix, so a rewrite of an old message makes everything
//    after it a cache miss. The cut region therefore only grows in large steps: a frozen boundary
//    moves forward only once enough stale bytes have piled up, and every message before it is cut
//    the same way on every request, so the prefix stays byte-identical (warm) between steps.
// 2. Selective digest (threshold compaction, no model call): the middle of the history that Pi
//    would summarise becomes a structured digest of what was asked, done and answered, when it is
//    small enough. The head (earlier summary) and the kept tail are untouched.
// 3. Full compaction: anything else (overflow, a manual /compact, a digest too large) falls back to
//    Pi's own model-written structured summary.

export interface MicroCompactOptions {
  /** The most recent tool results stay whole. */
  keepRecent: number;
  /** A tool result text larger than this is cut once it is stale. */
  oversizedBytes: number;
  /** What a cut result keeps. */
  headBytes: number;
  /** Stale oversized bytes that must pile up before the boundary moves (one cache miss). */
  advanceBytes: number;
}

export const MICRO_COMPACT: MicroCompactOptions = {
  keepRecent: 6,
  oversizedBytes: 8 * 1024,
  headBytes: 1024,
  advanceBytes: 48 * 1024,
};

type Block = { type: string; text?: string; [key: string]: unknown };
export interface LooseMessage {
  role: string;
  content?: string | Block[];
  toolName?: string;
  isError?: boolean;
  [key: string]: unknown;
}

export interface MicroState {
  /** Messages before this index are cut on every request. */
  boundary: number;
}

const bytes = (text: string) => Buffer.byteLength(text);

function textBytes(message: LooseMessage): number {
  if (!Array.isArray(message.content)) return 0;
  return message.content.reduce(
    (sum, block) => sum + (block.type === "text" ? bytes(block.text ?? "") : 0),
    0,
  );
}

const isOversizedResult = (message: LooseMessage, options: MicroCompactOptions) =>
  message.role === "toolResult" && textBytes(message) > options.oversizedBytes;

/** A stale tool result cut to its head: the same output for the same input, always. */
export function cutToolResult(message: LooseMessage, options: MicroCompactOptions): LooseMessage {
  if (!isOversizedResult(message, options) || !Array.isArray(message.content)) return message;
  const content = message.content.map((block) => {
    if (block.type !== "text" || bytes(block.text ?? "") <= options.headBytes) return block;
    const text = block.text ?? "";
    const head = Buffer.from(text).subarray(0, options.headBytes).toString().replace(/�+$/, "");
    return {
      ...block,
      text: `${head}\n…\n[older ${message.toolName ?? "tool"} output cut from ${bytes(text)} bytes to keep the context small; call again if it is needed]`,
    };
  });
  return { ...message, content };
}

/** Where the frozen boundary should be now: unchanged unless enough stale bytes piled up. */
export function nextBoundary(
  messages: readonly LooseMessage[],
  state: MicroState,
  options: MicroCompactOptions = MICRO_COMPACT,
): number {
  const results = messages.flatMap((message, index) =>
    message.role === "toolResult" ? [index] : [],
  );
  const staleUpTo =
    results.length > options.keepRecent ? (results.at(-options.keepRecent) ?? 0) : 0;
  const boundary = Math.min(state.boundary, messages.length);
  if (staleUpTo <= boundary) return boundary;
  let pending = 0;
  for (let index = boundary; index < staleUpTo; index++) {
    const message = messages[index];
    if (message && isOversizedResult(message, options))
      pending += textBytes(message) - options.headBytes;
  }
  return pending >= options.advanceBytes ? staleUpTo : boundary;
}

/** Tier 1: the messages for this request, with everything before the boundary cut. */
export function microCompact(
  messages: readonly LooseMessage[],
  state: MicroState,
  options: MicroCompactOptions = MICRO_COMPACT,
): { messages: LooseMessage[]; state: MicroState; changed: boolean } {
  const boundary = nextBoundary(messages, state, options);
  let changed = false;
  const out = messages.map((message, index) => {
    if (index >= boundary) return message;
    const cut = cutToolResult(message, options);
    if (cut !== message) changed = true;
    return cut;
  });
  return { messages: out, state: { boundary }, changed };
}

export const DIGEST_MAX_BYTES = 12 * 1024;
const LINE = 240;

function firstText(message: LooseMessage): string {
  if (typeof message.content === "string") return message.content;
  const text = (message.content ?? []).find((block) => block.type === "text")?.text ?? "";
  return text;
}

function oneLine(text: string, limit = LINE): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function toolCalls(message: LooseMessage): string[] {
  if (!Array.isArray(message.content)) return [];
  return message.content
    .filter((block) => block.type === "toolCall")
    .map((block) => String(block.name ?? "tool"));
}

function digestLine(message: LooseMessage): string | undefined {
  if (message.role === "user") return `- User: ${oneLine(firstText(message))}`;
  if (message.role === "assistant") {
    const said = oneLine(firstText(message));
    const calls = toolCalls(message);
    return (
      [said && `- Assistant: ${said}`, calls.length ? `- Called: ${calls.join(", ")}` : ""]
        .filter(Boolean)
        .join("\n") || undefined
    );
  }
  if (message.role === "toolResult")
    return `- ${message.toolName ?? "tool"}${message.isError ? " FAILED" : ""}: ${oneLine(firstText(message), 160)}`;
  return undefined;
}

/** Tier 2: a structured digest of the summarised middle, or undefined when it is too large. */
export function selectiveDigest(
  messages: readonly LooseMessage[],
  previousSummary: string | undefined,
  maxBytes = DIGEST_MAX_BYTES,
): string | undefined {
  const lines = messages.map(digestLine).filter((line): line is string => Boolean(line));
  const summary = [
    ...(previousSummary ? ["## Earlier summary", previousSummary.trim(), ""] : []),
    "## What happened since (digest of the trimmed history)",
    ...lines,
  ].join("\n");
  return bytes(summary) <= maxBytes ? summary : undefined;
}

interface CompactEvent {
  reason: "manual" | "threshold" | "overflow";
  preparation: {
    firstKeptEntryId: string;
    messagesToSummarize: unknown[];
    turnPrefixMessages: unknown[];
    tokensBefore: number;
    previousSummary?: string;
  };
}

/** Which tier a compaction takes: 2 returns the digest, 3 leaves it to Pi. */
export function compactionTier(event: CompactEvent): { tier: 2; summary: string } | { tier: 3 } {
  if (event.reason !== "threshold") return { tier: 3 };
  const middle = [
    ...event.preparation.messagesToSummarize,
    ...event.preparation.turnPrefixMessages,
  ];
  const summary = selectiveDigest(middle as LooseMessage[], event.preparation.previousSummary);
  return summary ? { tier: 2, summary } : { tier: 3 };
}

export function tieredCompaction(options: MicroCompactOptions = MICRO_COMPACT): InlineExtension {
  return {
    name: "tiered-compaction",
    factory: (pi) => {
      let state: MicroState = { boundary: 0 };
      pi.on("context", (event) => {
        const result = microCompact(event.messages as unknown as LooseMessage[], state, options);
        state = result.state;
        return result.changed
          ? { messages: result.messages as unknown as typeof event.messages }
          : undefined;
      });
      pi.on("session_before_compact", (event) => {
        const choice = compactionTier(event);
        // A compaction rewrites the history: the cut region starts again from its new start.
        state = { boundary: 0 };
        if (choice.tier === 3) return undefined;
        return {
          compaction: {
            summary: choice.summary,
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            tokensBefore: event.preparation.tokensBefore,
            details: { tier: 2 },
          },
        };
      });
    },
  };
}
