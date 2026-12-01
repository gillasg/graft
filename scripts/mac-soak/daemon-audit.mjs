import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Pass-2 stutter audit: every event-loop block the daemon logs is counted, summed and compared
// between the start and the end of a soak, so a long build or mapper call cannot hide.

export function daemonLogPath(env = process.env, platform = process.platform, home = homedir()) {
  if (env.GRAFT_DAEMON_LOG) return env.GRAFT_DAEMON_LOG;
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "Graft", "daemon-launchd.log");
  }
  return join(env.XDG_STATE_HOME || join(home, ".local", "state"), "graft", "daemon.log");
}

const BLOCK_RE = /event loop blocked (?:for )?(\d+) ms/g;

/** Every logged block in ms, plus its count, total and worst case. */
export function parseDaemonBlocks(text) {
  const blocks = [];
  const source = String(text ?? "");
  let match = BLOCK_RE.exec(source);
  while (match) {
    blocks.push(Number(match[1]));
    match = BLOCK_RE.exec(source);
  }
  BLOCK_RE.lastIndex = 0;
  const totalMs = blocks.reduce((sum, value) => sum + value, 0);
  return { count: blocks.length, totalMs, maxMs: blocks.length ? Math.max(...blocks) : 0, blocks };
}

export async function auditDaemonLog(options = {}) {
  const path = options.path ?? daemonLogPath();
  const raw = await readFile(path, "utf8").catch(() => "");
  const parsed = parseDaemonBlocks(raw);
  return {
    logPath: path,
    exists: raw.length > 0,
    bytes: Buffer.byteLength(raw),
    count: parsed.count,
    totalMs: parsed.totalMs,
    maxMs: parsed.maxMs,
    recentBlocks: parsed.blocks.slice(-10),
  };
}

/** Only the blocks logged after the start snapshot count against the soak. */
export function diffDaemonAudit(before, after) {
  const seen = Number(before?.count ?? 0);
  const blocks = Array.isArray(after?.recentBlocks) ? after.recentBlocks : [];
  const added = Math.max(0, Number(after?.count ?? 0) - seen);
  const worstOfNew = added > 0 ? blocks.slice(-added) : [];
  return {
    beforeCount: seen,
    afterCount: Number(after?.count ?? 0),
    newBlocks: added,
    newTotalMs: worstOfNew.reduce((sum, value) => sum + value, 0),
    newMaxMs: worstOfNew.length ? Math.max(...worstOfNew) : 0,
    soakBlocks: worstOfNew,
  };
}
