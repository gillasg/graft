// A CLI or MCP client tells the bridge its own process id when it connects. Its socket normally
// closes when it exits, but a killed process (SIGKILL, a crash) can leave a half-open connection
// behind. Watching the pid as well stops its cells at once, so a gone caller cannot keep Chrome
// driving a cell or hold a hand-off open.
export const CLIENT_LIVENESS_MS = 2_000;

export interface ClientSocket {
  readyState: number;
  once(event: "close", listener: () => void): unknown;
  terminate(): void;
}

/**
 * True while `pid` names a live process on this machine. `process.kill(pid, 0)` is the portable
 * probe: it throws ESRCH when the process is gone and EPERM when it exists under another user,
 * which still means alive.
 */
export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

export interface LivenessOptions {
  alive?: (pid: number) => boolean;
  intervalMs?: number;
}

/**
 * Calls `onGone` once when `pid` disappears. Returns a stop function that clears the watch. A
 * missing, invalid or own pid is never watched: the bridge itself is always alive.
 */
export function watchClientPid(
  pid: number | undefined,
  onGone: () => void,
  options: LivenessOptions = {},
): () => void {
  if (pid === undefined || pid === process.pid || !Number.isSafeInteger(pid) || pid <= 0)
    return () => undefined;
  const alive = options.alive ?? processAlive;
  let watched = true;
  const stop = (): void => {
    watched = false;
    clearInterval(timer);
  };
  const timer = setInterval(() => {
    if (!watched) return;
    if (alive(pid)) return;
    stop();
    onGone();
  }, options.intervalMs ?? CLIENT_LIVENESS_MS);
  timer.unref();
  return stop;
}
