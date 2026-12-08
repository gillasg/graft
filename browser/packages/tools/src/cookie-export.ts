// Cookie file export, shared by browserkit's bridge and Graft's daemon: whichever process holds
// the browser link reads one domain's raw cookies and writes them straight to a private file.
// Only `{ count, path }` ever goes back to the caller.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute } from "node:path";

/**
 * Writes text to a file only its owner can read (mode 0600), atomically: a fresh temp file
 * (exclusive create), fsync, then rename over the target. A failed write leaves no temp behind
 * and never touches an existing file at `path`.
 */
export function writePrivate(path: string, text: string): void {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temp, "wx", 0o600);
    writeSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(temp);
    } catch {
      // Nothing was created, or it is already gone.
    }
    throw error;
  }
}

type Json = Record<string, unknown>;
type RunCell = (request: Json, cookieExport: { domain: string }) => Promise<Json>;

/**
 * Writes one domain's cookies, values included, to a private file (mode 0600) and answers only
 * the count and path. The raw values stay in the process that ran the cell (the bridge or the
 * daemon): no client ever receives them, and the run's progress events are not forwarded.
 */
export async function exportCookiesToFile(request: Json, run: RunCell): Promise<Json> {
  const domain = typeof request.domain === "string" ? request.domain.trim() : "";
  const out = typeof request.out === "string" ? request.out : "";
  if (!/^\.?[a-z0-9.-]{1,253}$/i.test(domain))
    return { error: "INVALID_INPUT: cookies.exportFile needs a domain like example.com" };
  if (!isAbsolute(out))
    return { error: "INVALID_INPUT: cookies.exportFile needs an absolute out path" };
  const code = `(async () => browser.cookies.list({domain: ${JSON.stringify(domain)}, values: true}))()`;
  const reply = await run(
    { code, session: "browserkit-cookie-export", timeoutMs: 30000 },
    { domain },
  );
  if (typeof reply.error === "string") return { error: reply.error };
  const listed = reply.value as { cookies?: unknown[] } | undefined;
  if (!listed || !Array.isArray(listed.cookies))
    return { error: "COOKIE_EXPORT_FAILED: the browser did not return a cookie list" };
  try {
    const count = listed.cookies.length;
    writePrivate(out, JSON.stringify({ cookies: listed.cookies, count }, null, 2) + "\n");
  } catch (error) {
    return { error: `COOKIE_EXPORT_FAILED: ${(error as Error).message}` };
  }
  return { count: listed.cookies.length, path: out };
}
