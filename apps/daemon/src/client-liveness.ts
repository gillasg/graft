// A CLI caller tells the daemon its own process id when it connects. Its socket normally closes
// when it exits, but a killed process (SIGKILL, a crash, a closed laptop) can leave a half-open
// connection behind. Watching the pid as well means its in-flight cells, tool calls and hand-offs
// stop and release their tabs at once instead of driving Chrome for another client.
export const CLIENT_LIVENESS_MS = 2_000;

/** The socket shape a watch needs: the daemon's own WebSocket, or a fake in tests. */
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
 * missing, invalid or own pid is never watched: the daemon itself is always alive.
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

/** Watches a connected client by pid and stops watching when its socket closes anyway. */
export function watchClientSocket(
  socket: ClientSocket,
  pid: number | undefined,
  options: LivenessOptions = {},
): () => void {
  const stop = watchClientPid(pid, () => socket.terminate(), options);
  socket.once("close", stop);
  return stop;
}
