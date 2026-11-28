import { execFile } from "node:child_process";

// Runs one of the operating system's own keychain tools. Arguments go straight to execFile (no
// shell, so nothing in them is ever read as syntax), and secrets only ever travel on stdin: a
// password in a command line can be read by any process that lists processes.

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** The tool is not installed (ENOENT). */
  missing?: boolean;
}

export type Runner = (
  command: string,
  args: readonly string[],
  input?: string,
) => Promise<RunResult>;

const TIMEOUT_MS = 20_000;

export const runCommand: Runner = (command, args, input) =>
  new Promise((resolve) => {
    const child = execFile(
      command,
      [...args],
      { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const errno = (error as NodeJS.ErrnoException | null)?.code;
        resolve({
          code: error ? (typeof errno === "number" ? errno : 1) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
          ...(errno === "ENOENT" ? { missing: true } : {}),
        });
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input ?? "");
  });
