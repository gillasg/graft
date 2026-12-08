import { useEffect, useState, type ReactElement } from "react";
import {
  formatSpend,
  spendFor,
  USD_TO_INR,
  type ModelPrice,
  type Spend,
  type TokenUsage,
} from "@graft/protocol";
import type { ComposerModel, EffectiveComposerModel } from "./chat-composer.js";
import type { TranscriptRow } from "./transcript-model.js";
import { describeToolAction } from "./chat-activity-summary.js";

// One quiet line under the transcript: what the run is doing, how long it has worked, and what
// this chat has cost so far. It shows only when it has something to say, so a chat that has not
// run yet has no empty footer under it.

export type ChatModel = ComposerModel | EffectiveComposerModel | null | undefined;

/** Every assistant turn's tokens, added up. A message with no usage is skipped, not zeroed. */
export function transcriptUsage(rows: readonly TranscriptRow[]): TokenUsage {
  const total: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const row of rows) {
    if (row.kind !== "entry") continue;
    const usage = row.entry.message?.usage;
    if (!usage) continue;
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheWrite += usage.cacheWrite;
  }
  return total;
}

export function transcriptSpend(rows: readonly TranscriptRow[], model: ChatModel): Spend {
  const usage = transcriptUsage(rows);
  const side = sideSpendUsd(rows);
  if (!usage.input && !usage.output && !usage.cacheRead && !usage.cacheWrite)
    return side ? spendForUsd(side) : { usd: 0, inr: 0, priced: false };
  const turns = spendFor(model?.provider, model?.id, usage);
  return side ? { ...spendForUsd(turns.usd + side), priced: turns.priced } : turns;
}

/** Decision checks and subagents the chat ran, recorded beside its turns (`pi.appendUsage`). */
function sideSpendUsd(rows: readonly TranscriptRow[]): number {
  let total = 0;
  for (const row of rows) if (row.kind === "entry") total += row.entry.sideSpendUsd ?? 0;
  return total;
}

function spendForUsd(usd: number): Spend {
  return { usd, inr: usd * USD_TO_INR, priced: true };
}

/** `0s`, `12s`, `1m 12s`: how long the run has worked, in words a person reads. */
export function workedFor(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** The last turn's start, when it is still running, and the total it has taken. */
export function runTiming(
  rows: readonly TranscriptRow[],
  now = Date.now(),
): {
  active: boolean;
  label: string;
} {
  const timing = [...rows].reverse().find((row) => row.timing)?.timing;
  if (!timing) return { active: false, label: "" };
  const active = !timing.finished;
  const end = active ? now : timing.lastTokenAt;
  return { active, label: workedFor(end - timing.startedAt) };
}

/** The crisp word for what the run is doing now: a running step, else Working. */
export function statusWord(rows: readonly TranscriptRow[], running: boolean): string {
  if (!running) return "";
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind !== "tool-group") continue;
    const step = [...row.group.steps].reverse().find((item) => item.state === "running");
    if (step) return describeToolAction(step);
  }
  return "Working";
}

export interface ChatStatusLineProps {
  rows: readonly TranscriptRow[];
  model: ChatModel;
  /** A run is in flight. */
  running?: boolean;
  /** The chat is waiting on the user: an ask, an approval or a hand-off. */
  waiting?: boolean;
  /** The last run stopped on an error. */
  failed?: boolean;
  /** The model's price row, when the caller already has one (the pricing table page). */
  price?: ModelPrice;
}

export function ChatStatusLine({
  rows,
  model,
  running = false,
  waiting = false,
  failed = false,
}: ChatStatusLineProps): ReactElement | null {
  const now = useNow(running);
  const timing = runTiming(rows, now);
  const spend = transcriptSpend(rows, model);
  const word = wordFor(rows, { running, waiting, failed });
  if (!word && !timing.label && !spend.priced) return null;
  return (
    <p className="chat-status-line" role="status" aria-live="polite">
      {word && <span className="chat-status-word">{word}</span>}
      {timing.label && <span className="chat-status-time">Worked for {timing.label}</span>}
      {spend.priced && (
        <span className="chat-status-spend" title={spendTitle(spend, model)}>
          {formatSpend(spend)}
        </span>
      )}
    </p>
  );
}

function wordFor(
  rows: readonly TranscriptRow[],
  state: { running: boolean; waiting: boolean; failed: boolean },
): string {
  if (state.waiting) return "Waiting for you";
  if (state.failed) return "Stopped on an error";
  return statusWord(rows, state.running);
}

function spendTitle(spend: Spend, model: ChatModel): string {
  const name = model ? `${model.provider}/${model.id}` : "this model";
  const price = spend.price;
  return price
    ? `${name}: $${price.input}/M in, $${price.output}/M out, $${price.cacheRead}/M cached`
    : `${name}: this session so far`;
}

/** Ticks the elapsed timer only while a run is going, so an idle chat does no work. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
