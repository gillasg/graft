// Graft's exit codes: 0 ok, 1 a runtime or action error, 2 a usage error (an unknown command, a
// missing or wrong argument, or input a command needs). Errors from site commands keep their own
// codes past that: 3 signed out, 4 no browser, 5 the API failed, 6 a bot wall answered.

export const EXIT_CODES: Record<string, number> = {
  failed: 1,
  "missing-input": 2,
  "signed-out": 3,
  "browser-offline": 4,
  broken: 5,
  challenged: 6,
};

/** A usage error: marked as one, or a message that starts with the command's usage line. */
export function isUsageError(error: unknown): boolean {
  return (
    error instanceof Error &&
    ((error as { usage?: unknown }).usage === true || /^Usage: /.test(error.message))
  );
}

export function exitCodeFor(error: unknown, kind: string): number {
  return isUsageError(error) ? 2 : (EXIT_CODES[kind] ?? 1);
}
