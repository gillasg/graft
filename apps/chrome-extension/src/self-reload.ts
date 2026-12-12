// The extension reloads itself when the daemon runs a newer build. Chrome brings an extension the
// user loaded from chrome://extensions straight back, but one started with --load-extension (a
// Chrome for Testing profile, an eval browser) is unloaded by chrome.runtime.reload() and never
// returns: no alarm or event can wake it, and the browser stays offline until Chrome restarts.
// The worker notes each reload it asks for. A worker that starts long after the last one asked
// for, with the note still unanswered, came back only because Chrome restarted: this profile
// cannot reload itself, so it keeps the link on its current build instead.

export const SELF_RELOAD_KEY = "graft-last-self-reload";
export const RELOAD_PENDING_KEY = "graft-self-reload-pending";
export const RELOAD_BROKEN_KEY = "graft-self-reload-broken";
/** The daemon build this extension last reloaded itself for, if it passed one in. */
export const RELOAD_FOR_KEY = "graft-self-reload-for";
const SELF_RELOAD_GAP_MS = 10 * 60_000;
/** A reload Chrome honours restarts the worker within seconds. */
const RELOAD_RETURN_MS = 60_000;

export interface ReloadStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

/** On worker start: settle the note left by the last self-reload. */
export async function noteWorkerStart(storage: ReloadStorage, now = Date.now()): Promise<void> {
  const pending = Number((await storage.get(RELOAD_PENDING_KEY))[RELOAD_PENDING_KEY] ?? 0);
  if (!pending) return;
  await storage.remove(RELOAD_PENDING_KEY);
  if (now - pending > RELOAD_RETURN_MS) await storage.set({ [RELOAD_BROKEN_KEY]: true });
}

/**
 * Whether to reload for a new build now; records the reload when it says yes. `build` is the
 * daemon build being asked for, when the caller has it: one mismatched build gets exactly one
 * self-reload. A reload that came back still mismatched (the loaded folder is not the folder
 * the build was written to, so Chrome reloads the same old files forever) must not loop every
 * ten minutes indefinitely; a different build later may still reload.
 */
export async function mayReloadForBuild(
  storage: ReloadStorage,
  now = Date.now(),
  build?: string,
): Promise<boolean> {
  const stored = await storage.get(SELF_RELOAD_KEY);
  if ((await storage.get(RELOAD_BROKEN_KEY))[RELOAD_BROKEN_KEY] === true) return false;
  // At most one self-reload per 10 minutes: an extension loaded from another folder never
  // matches the daemon's build, and must not reload on every heartbeat.
  if (now - Number(stored[SELF_RELOAD_KEY] ?? 0) < SELF_RELOAD_GAP_MS) return false;
  if (build && (await storage.get(RELOAD_FOR_KEY))[RELOAD_FOR_KEY] === build) return false;
  await storage.set({
    [SELF_RELOAD_KEY]: now,
    [RELOAD_PENDING_KEY]: now,
    ...(build ? { [RELOAD_FOR_KEY]: build } : {}),
  });
  return true;
}
