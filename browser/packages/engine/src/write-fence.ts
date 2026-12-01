// Write fencing: a write names the moment it sends its change with enteringCommit("place-order").
// Once a mark is entered (or the step that entered it lost its result), the mark is settled for the
// rest of the write session, keyed by its name alone, so a renamed or edited copy of the same step
// cannot send it twice. Entering a settled mark throws CommitAlreadySent before anything is sent.
// Only proof from the site that nothing was created reopens a mark: a 5xx, a timeout or a
// "duplicate"/409 answer is not proof, because the change may still have landed.
//
// The factory is self-contained (no imports, no outer names) so the realm runtime can embed its
// source and the cell API keeps the exact logic the unit tests cover.

export type CommitState = "settled" | "reopened";

export interface FencedCommit {
  name: string;
  state: CommitState;
  /** The step that entered the mark, when the caller named one. */
  step?: string;
  /** Entered by a step whose result never came back: the site may have the change. */
  streamLost?: boolean;
  at: number;
}

/** What the site said when it turned the write down. */
export interface SiteRefusal {
  /** HTTP status of the answer, when there was one. */
  status?: number;
  /** The site's answer was read whole and it says nothing was created. */
  refusedWhole?: boolean;
  /** The same form came back with field errors. */
  formErrors?: boolean;
  /** The answer said the item already exists. */
  duplicate?: boolean;
  /** No answer arrived before the deadline. */
  timedOut?: boolean;
}

export interface WriteFence {
  enteringCommit(name: string, options?: { step?: string }): FencedCommit;
  /** Marks a mark as entered by a step whose result was lost mid-commit. */
  streamLost(name: string, options?: { step?: string }): FencedCommit;
  notCommitted(name: string, options: { siteRefused: SiteRefusal }): boolean;
  fencedCommits(): FencedCommit[];
  /** A step failed: after a commit or a state-changing request, read the site back first. */
  stepFailed(options: { enteredCommit?: boolean; sentWrites?: number }): { verifyFirst: boolean };
  verifyFirst(): boolean;
  /** A read-back happened: the next step may act again. */
  verified(): void;
  /** The commit marks entered and not yet read back. */
  awaitingReadBack(): string[];
  /** Refuses a second sign-in between a commit and its read-back (second-sign-in.ts). */
  beforeSignIn(): void;
}

/** One write session's commit journal. */
export function createWriteFence(now: () => number = Date.now): WriteFence {
  const marks = new Map<string, FencedCommit>();
  let mustVerify = false;
  const unread = new Set<string>();
  const markName = (name: unknown): string => {
    const text = String(name ?? "").trim();
    if (!text) throw new Error("enteringCommit(name) needs a non-empty mark name");
    return text;
  };
  const alreadySent = (mark: FencedCommit): Error => {
    const error = new Error(
      `CommitAlreadySent: commit "${mark.name}" was already entered${mark.streamLost ? " (its result was lost)" : ""}; it is not sent again. The change may have applied: read the site back to verify before anything else.`,
    );
    error.name = "CommitAlreadySent";
    return error;
  };
  const settle = (name: unknown, step: string | undefined, streamLost: boolean): FencedCommit => {
    const key = markName(name);
    const prior = marks.get(key);
    if (prior?.state === "settled") throw alreadySent(prior);
    const mark: FencedCommit = {
      name: key,
      state: "settled",
      ...(step ? { step } : {}),
      ...(streamLost ? { streamLost: true } : {}),
      at: now(),
    };
    marks.set(key, mark);
    unread.add(key);
    return mark;
  };
  const provesNothingCreated = (refusal: SiteRefusal): boolean => {
    if (refusal.duplicate || refusal.timedOut) return false;
    const status = refusal.status;
    if (status === undefined || status >= 500 || status === 409) return false;
    return refusal.refusedWhole === true || refusal.formErrors === true;
  };
  return {
    enteringCommit: (name, options) => settle(name, options?.step, false),
    streamLost: (name, options) => {
      const key = markName(name);
      const prior = marks.get(key);
      if (prior?.state === "settled") {
        prior.streamLost = true;
        return prior;
      }
      return settle(key, options?.step, true);
    },
    notCommitted: (name, options) => {
      const mark = marks.get(markName(name));
      if (!mark || !provesNothingCreated(options?.siteRefused ?? {})) return false;
      mark.state = "reopened";
      return true;
    },
    fencedCommits: () =>
      [...marks.values()].filter((mark) => mark.state === "settled").map((mark) => ({ ...mark })),
    stepFailed: (options) => {
      if (options.enteredCommit || (options.sentWrites ?? 0) > 0) mustVerify = true;
      return { verifyFirst: mustVerify };
    },
    verifyFirst: () => mustVerify,
    verified: () => {
      mustVerify = false;
      unread.clear();
    },
    awaitingReadBack: () => [...unread],
    beforeSignIn: () => {
      if (!unread.size) return;
      const error = new Error(
        `SecondSignInRefused: a sign-in would sit between commit "${[...unread].join('", "')}" and its read-back; read the site back first`,
      );
      error.name = "SecondSignInRefused";
      throw error;
    },
  };
}
