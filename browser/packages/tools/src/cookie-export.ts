// Private file writes (mode 0600, atomic). Graft never exports raw cookie values.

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
