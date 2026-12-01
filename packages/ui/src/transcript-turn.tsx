import { useEffect, useRef, useState, type ReactElement } from "react";
import type { TranscriptRow, ToolStep } from "./transcript-model.js";
import { ChatActivityGroup } from "./chat-activity.js";
import { DisclosureChevron } from "./activity-icons.js";
import { TranscriptMessage } from "./transcript-message.js";
import { TurnThinking } from "./turn-thinking.js";
import type { AnswerOffer } from "./answer-lines.js";
import { runVisibleInterval } from "./visible-work.js";
import { showThinkingKey, useAgentFlag } from "./agent-tab-view.js";
import { formatSeconds } from "./turn-receipt.js";
import { mergeHiddenThinking } from "./transcript-assistant-entry.js";
export interface TranscriptActions {
  actionsDisabled: boolean;
  onEditEntry?: (entryId: string) => Promise<void> | void;
  onBranchEntry?: (entryId: string) => Promise<void> | void;
  onAnswerOffer?(offer: AnswerOffer): void;
  onAnswerWrong?(): void;
  /** Sends the turn's prompt again. */
  onRetry?(text: string): void;
}
export function transcriptTurns(rows: readonly TranscriptRow[]): TranscriptRow[][] {
  const turns: TranscriptRow[][] = [];
  for (const row of rows) {
    if ((row.kind === "entry" && row.entry.message?.role === "user") || !turns.length)
      turns.push([]);
    turns.at(-1)?.push(row);
  }
  return turns;
}
export function TranscriptTurn({
  rows,
  actions,
  live = false,
}: {
  rows: readonly TranscriptRow[];
  actions: TranscriptActions;
  /** The turn currently running; only it may tick. Earlier turns keep their duration. */
  live?: boolean;
}): ReactElement {
  const state = turnState(rows, live);
  const outer = useRef<HTMLDetailsElement>(null);
  const now = useTurnClock(state.active, outer);
  const [showThinking] = useAgentFlag(showThinkingKey, true);
  const seconds = secondsOf(rows, state.steps, state.active ? now : undefined);
  // One quiet footer under the answer: how long the turn took, and Copy.
  const answerKey = state.active
    ? undefined
    : lastAssistantKey(state.final.length ? state.final : rows);
  const duration = seconds === undefined ? undefined : formatSeconds(seconds);
  const final = (row: TranscriptRow): ReactElement =>
    renderRow(row, actions, true, row.key === answerKey ? duration : undefined);
  if (!state.hasWork)
    return <>{rows.map((row) => (row.key === answerKey ? final(row) : renderRow(row, actions)))}</>;
  return (
    <>
      {state.before.map((row) => renderRow(row, actions))}
      <details
        ref={outer}
        className="activity-card transcript-turn"
        data-running={String(state.active)}
        data-failed={String(state.steps.some((step) => step.isError))}
      >
        <summary>
          <span className="activity-duration">{headerLabel(state.active, seconds)}</span>
          {!state.active && state.stopped ? (
            <span className="turn-stopped" data-testid="turn-stopped">
              Stopped
            </span>
          ) : null}
          <DisclosureChevron />
        </summary>
        <div className="turn-work">
          <TurnWork
            rows={state.work}
            latest={rows.at(-1)}
            active={state.active}
            actions={actions}
            showThinking={showThinking}
          />
          {showThinking && <TurnThinking rows={state.final} />}
        </div>
      </details>
      {state.final.map(final)}
    </>
  );
}

/** The turn's answer: its last assistant message, which carries the turn's footer. */
function lastAssistantKey(rows: readonly TranscriptRow[]): string | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "entry" && row.entry.message?.role === "assistant") return row.key;
  }
  return undefined;
}

/** The user stopped this turn: its last assistant message ended as aborted. */
export function turnStopped(rows: readonly TranscriptRow[]): boolean {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind !== "entry") continue;
    const message = row.entry.message as { role?: string; stopReason?: string } | undefined;
    if (message?.role === "assistant") return message.stopReason === "aborted";
  }
  return false;
}

function turnState(rows: readonly TranscriptRow[], live: boolean) {
  const steps = rows.flatMap((row) => (row.kind === "tool-group" ? row.group.steps : []));
  const streaming = rows.some(
    (row) => row.kind === "transient" && row.message.role === "assistant",
  );
  const timing = rows.find((row) => row.timing)?.timing;
  // Only the turn that is running now ticks. An earlier turn stays fixed even if its run's
  // last events arrived after the next prompt was already queued.
  const active =
    live &&
    !timing?.finished &&
    (Boolean(timing) || streaming || steps.some((step) => step.state === "running"));
  const userIndex = rows.findIndex(
    (row) => row.kind === "entry" && row.entry.message?.role === "user",
  );
  const body = rows.slice(userIndex + 1);
  const index = findFinalAnswer(body);
  return {
    steps,
    timing,
    active,
    stopped: turnStopped(rows),
    hasWork: Boolean(steps.length || active),
    before: rows.slice(0, userIndex + 1),
    work: index < 0 ? body : body.slice(0, index),
    final: index < 0 ? [] : body.slice(index),
  };
}
function TurnWork({
  rows,
  latest,
  active,
  actions,
  showThinking,
}: {
  rows: readonly TranscriptRow[];
  latest: TranscriptRow | undefined;
  active: boolean;
  actions: TranscriptActions;
  showThinking: boolean;
}): ReactElement {
  // Hidden thinking leaves no gap: the tool batches it split read as one group.
  const shown = mergeHiddenThinking(rows, !showThinking);
  const tail = rows.at(-1) === latest ? shown.at(-1) : undefined;
  return (
    <>
      {shown.map((row) =>
        row.kind === "tool-group" ? (
          <ChatActivityGroup key={row.key} group={row.group} streaming={active && row === tail} />
        ) : (
          renderRow(row, actions, !showThinking)
        ),
      )}
    </>
  );
}
function findFinalAnswer(rows: readonly TranscriptRow[]): number {
  let lastTool = -1;
  rows.forEach((row, index) => {
    if (row.kind === "tool-group") lastTool = index;
  });
  return rows.findIndex(
    (row, index) =>
      index > lastTool &&
      ((row.kind === "entry" &&
        row.entry.message?.role === "assistant" &&
        row.entry.message.stopReason === "stop") ||
        (row.kind === "transient" &&
          row.message.role === "assistant" &&
          row.message.content.some((block) => block.type === "text" && block.text.trim()))),
  );
}
function renderRow(
  row: TranscriptRow,
  actions: TranscriptActions,
  hideThinking = false,
  duration?: string,
): ReactElement {
  if (row.kind === "tool-group") return <ChatActivityGroup key={row.key} group={row.group} />;
  return (
    <TranscriptMessage
      key={row.key}
      row={row}
      hideThinking={hideThinking}
      duration={duration}
      {...actions}
    />
  );
}
/**
 * The turn's header once it has finished: `Worked for 33s`, or plain `Worked` when no time is
 * known.
 */
export function workedLabel(seconds: number | undefined): string {
  return seconds === undefined ? "Worked" : `Worked for ${formatSeconds(seconds)}`;
}

/** The turn's header: it ticks while the turn runs, then says how long the turn worked. */
function headerLabel(active: boolean, seconds: number | undefined): string {
  return active ? `Working · ${formatSeconds(seconds ?? 0)}` : workedLabel(seconds);
}

/**
 * The turn's own span: its start, and its last event unless it is still running. Undefined when
 * the turn carries no timed events, so a missing duration is never shown as `0s`.
 */
function secondsOf(
  rows: readonly TranscriptRow[],
  steps: readonly ToolStep[],
  now?: number,
): number | undefined {
  const { start, end } = spanOf(rows, steps, now);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return Math.max(0, Math.floor((end - start) / 1000));
}

function spanOf(
  rows: readonly TranscriptRow[],
  steps: readonly ToolStep[],
  now?: number,
): { start: number; end: number } {
  const found = rows.find((row) => row.timing)?.timing;
  const timestamps = assistantTimes(rows);
  const ownEnd = Math.max(
    ...timestamps,
    ...steps.map((step) => step.endedAt ?? step.lastActivityAt ?? step.startedAt),
  );
  // A settled turn can be handed the next run's live timing while that run streams; it starts
  // after everything this turn did, so it is not this turn's span (it read as "0s").
  const timing =
    !now && found && Number.isFinite(ownEnd) && found.startedAt > ownEnd ? undefined : found;
  const start =
    timing?.startedAt ?? Math.min(...timestamps, ...steps.map((step) => step.startedAt));
  const end =
    now ??
    Math.max(
      timing?.lastTokenAt ?? 0,
      ...timestamps,
      ...steps.map((step) => step.endedAt ?? step.lastActivityAt ?? step.startedAt),
    );
  return { start, end };
}

/** When each of the turn's assistant messages was written, in ms. */
function assistantTimes(rows: readonly TranscriptRow[]): number[] {
  return rows.flatMap((row) =>
    row.kind === "entry" && row.entry.message?.role === "assistant"
      ? [Date.parse(row.entry.timestamp)].filter(Number.isFinite)
      : [],
  );
}

/** A turn's header for tests: whether it is ticking, and the seconds it shows. */
export function turnSummary(
  rows: readonly TranscriptRow[],
  live: boolean,
  now: number,
): { active: boolean; seconds: number | undefined } {
  const state = turnState(rows, live);
  return {
    active: state.active,
    seconds: secondsOf(rows, state.steps, state.active ? now : undefined),
  };
}
function useTurnClock(active: boolean, outer: React.RefObject<HTMLDetailsElement | null>): number {
  const initialized = useRef(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) {
      if (outer.current) outer.current.open = false;
      return;
    }
    if (!initialized.current && outer.current) outer.current.open = true;
    initialized.current = true;
    // Only a visible chat needs a live elapsed time; a background tab's 250 ms tick re-renders
    // every turn and tool row even when nobody can see it.
    return runVisibleInterval(() => setNow(Date.now()), 250);
  }, [active]);
  return now;
}
