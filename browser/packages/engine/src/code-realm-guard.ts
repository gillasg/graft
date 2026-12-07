// The bounds that keep a browser_code cell from hurting the process that runs it. A cell's own
// deadline is minutes long because it waits on pages; the synchronous stretch inside it must be
// short, because nothing else in its worker thread can run while it spins. A hot loop is stopped
// by the vm's own timeout (which a cell cannot catch) and the realm is replaced, so the next cell
// starts clean instead of queueing behind it.

/** The heap a realm worker may use. A runaway script fails this instead of the daemon. */
export const REALM_WORKER_HEAP_MB = 128;
/** How long one synchronous stretch of a cell may run before it is treated as a hot loop. */
export const SYNC_HOT_LOOP_MS = 2_000;

export function realmResourceLimits(): { maxOldGenerationSizeMb: number } {
  return { maxOldGenerationSizeMb: REALM_WORKER_HEAP_MB };
}

/** V8's script-timeout text, as vm.runInContext throws it. */
export function isHotLoopTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /script execution timed out|execution timed out/i.test(message);
}

export function hotLoopMessage(ms = SYNC_HOT_LOOP_MS): string {
  const seconds = Math.max(0.1, Math.round((ms / 1000) * 10) / 10);
  return `TIMEOUT: browser code timed out after ${seconds} s of synchronous work (a hot loop the cell cannot catch), so the cell was stopped and the chat's browser runtime reset (variables from this cell are gone). Add an await, a page.wait(), or split the work across cells.`;
}

/**
 * Wraps a cell's source in the async function a REPL cell runs in, so a top-level `await` works
 * and a bare top-level `return` is the cell's value. Source that is already wrapped is left alone.
 */
export function ensureAsyncCellSource(code: string): string {
  const source = String(code ?? "");
  if (/^\s*(?:\(async\s*(?:function)?|async\s*\(|\(\s*async)/.test(source)) return source;
  return `(async () => {${source}\n})()`;
}
