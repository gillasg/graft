import type { BrowserStep } from "@browserkit/protocol";
import { maskTokenPatterns, maskTokenPatternsInValue } from "./token-patterns.js";
import { toRealm } from "./code-realm-link.js";
import { browserErrorContext, browserErrorDetail, errorCode } from "./native-browser-common.js";
import { describeKernelError } from "./kernel-errors.js";

/** The tabs a cell may act on: its run targets plus the tabs it opened itself. */
export function cellUsesTab(
  cell: {
    run: { targets: readonly { tabId: number }[] };
    opened: ReadonlyMap<string, { tabId: number }>;
  },
  tabId: number,
): boolean {
  if (cell.run.targets.some((target) => target.tabId === tabId)) return true;
  for (const target of cell.opened.values()) if (target.tabId === tabId) return true;
  return false;
}

/** Every tab a cell touched: run targets, tabs it opened, and tabs its steps acted on. */
export function cellTabIds(cell: {
  run: { targets: readonly { tabId: number }[] };
  opened: ReadonlyMap<string, { tabId: number }>;
  steps: readonly Record<string, unknown>[];
}): number[] {
  const ids = new Set<number>(cell.run.targets.map((target) => target.tabId));
  for (const target of cell.opened.values()) ids.add(target.tabId);
  for (const step of cell.steps) {
    const target = (step.action as { target?: { tabId?: unknown } } | undefined)?.target;
    if (typeof target?.tabId === "number") ids.add(target.tabId);
  }
  return [...ids];
}

export interface TabCellLike {
  run: {
    chatId: string;
    cellId: string;
    targets: readonly { tabId: number }[];
  };
  opened: ReadonlyMap<string, { tabId: number }>;
  done?: boolean;
}

/**
 * The pill's ■ on a tab: abort the cell driving that tab (a running job on it cancels its
 * chat's jobs). The user pressing Stop on the page must never just open the side panel — the
 * realm gets the same interrupt the chat's own Stop sends. True when something was aborted.
 */
export function cancelForTab(
  cells: Iterable<TabCellLike>,
  jobs: Iterable<TabCellLike & { status: string }>,
  tabId: number,
  interrupt: (chatId: string, cellId: string) => void,
  cancelJobsOf: (chatId: string) => void,
): boolean {
  for (const cell of cells) {
    if (cell.done || !cellUsesTab(cell, tabId)) continue;
    interrupt(cell.run.chatId, cell.run.cellId);
    return true;
  }
  for (const job of jobs) {
    if (job.status !== "running" || !cellUsesTab(job, tabId)) continue;
    cancelJobsOf(job.run.chatId);
    return true;
  }
  return false;
}

/**
 * Tabs to rest when a cell ends: every tab it touched that no other live cell or job still
 * drives. The host removes the synthetic cursor and pill from exactly these.
 */
export function restedTabIds(
  cell: TabCellLike & { steps: readonly Record<string, unknown>[] },
  others: Iterable<TabCellLike>,
): number[] {
  const live = [...others];
  return cellTabIds(cell).filter((tabId) => !live.some((other) => cellUsesTab(other, tabId)));
}

/** A deadline keeps the realm. The realm posts whatever the cell had already built. */
export function interruptCell(chatId: string, cellId: string): void {
  void toRealm({
    kind: "interrupt",
    chatId,
    cellId,
  }).catch(() => undefined);
}

/** What a finished cell posts back to the host. */
export type CellOutcome = {
  value?: unknown;
  output?: string;
  error?: string;
  reset?: boolean;
  screenshots?: string[];
};

/**
 * Helper CDP is not an agent step. The step schema is strict, so this flag leaves the request
 * and the caller keeps it on the log entry instead.
 */
export function takeInternal(value: Record<string, unknown>): boolean {
  const internal = value.internal === true;
  if (internal) delete value.internal;
  return internal;
}

/** Append a note to an action result, in the same `; `-joined style steps already use. */
export function addNote(result: unknown, note: string): void {
  const action = result as { kind?: string; note?: string };
  if (action.kind === "action") action.note = action.note ? `${action.note}; ${note}` : note;
}

/** A failed step's one-line code and words, for the trace and the model. */
export function describeCellError(error: unknown): string {
  const code = errorCode(error);
  const detail = browserErrorDetail(error);
  const message = error instanceof Error ? error.message : String(error);
  const text =
    detail ??
    (message.startsWith(code) ? message.slice(code.length).replace(/^:\s*/, "") : message);
  return describeKernelError(code, text, browserErrorContext(error));
}

/**
 * A step that may submit a password form. Clicks by id, Playwright-style clicks (pointer steps at
 * the element's point) and Enter all count: naming only buttons called "Continue" missed the
 * clicks agents mostly make, and their logins were never saved. A click on a page with no
 * password form costs one quick probe and saves nothing.
 */
export function isSubmitLike(step: BrowserStep): boolean {
  if (step.op === "press") return /^(Enter|NumpadEnter)$/i.test(step.key);
  if (step.op === "keys") return /\n|\r|\{?Enter\}?/i.test(step.keys);
  if (step.op === "pointer") return step.action === "click" || step.action === "doubleClick";
  if (step.op !== "click" && step.op !== "hold") return false;
  const element = step.element;
  if (element?.kind === "locator" && element.role !== "button") return element.role === "link";
  return true;
}

/**
 * What the result message carries: the transcript (the cell's own output plus the host's trailing
 * notes), the return value and the error, with every listed token shape masked on this output
 * path — a token pasted into a plain field and echoed back by the cell's own code (a log line or
 * a returned field value) is redacted here, never silently dropped. Screenshot paths pass.
 */
export function cellResultFields(
  result: CellOutcome,
  trailing = "",
): {
  output: string;
  value?: unknown;
  screenshots?: string[];
  error?: string;
} {
  return {
    output: maskTokenPatterns((result.output ?? "") + trailing).slice(0, 1_000_000),
    ...(result.value !== undefined ? { value: maskTokenPatternsInValue(result.value) } : {}),
    ...(result.screenshots?.length ? { screenshots: result.screenshots.slice(0, 32) } : {}),
    ...(result.error ? { error: maskTokenPatterns(result.error).slice(0, 20_000) } : {}),
  };
}
