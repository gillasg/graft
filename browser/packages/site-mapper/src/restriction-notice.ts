// Runtime restrictions the user may lift: the 24-hour API pause after a bot check, the human
// volume cap, and API pacing / a 429 slowdown. Every one says what happened in plain English,
// whether it can be overridden, and the exact call that overrides it. Notices ride on the next
// tool answer so the agent can tell the user instead of silently obeying a limit.

export type RestrictionId =
  | "api-pause"
  | "api-fallback"
  | "volume-cap"
  | "api-pacing"
  | "rate-limit-slowdown"
  | "visible-page-write";

export interface RestrictionNotice {
  code: string;
  restriction: RestrictionId;
  /** The short technical cause, for logs and tests. */
  reason: string;
  /** Whether the user can lift this restriction right now. */
  overridable: boolean;
  /** The exact call that lifts it; empty when it cannot be lifted. */
  howToOverride: string;
  /** One sentence written for the user, not for the agent. */
  plainEnglish: string;
}

export interface RestrictionDraft extends Omit<RestrictionNotice, "overridable" | "howToOverride"> {
  overridable?: boolean;
  howToOverride?: string;
}

const DEDUPE_MS = 30_000;
const MAX_NOTICES = 12;
const queues = new Map<string, RestrictionNotice[]>();
const lastAt = new Map<string, number>();
let clock: () => number = () => Date.now();

/** Swaps the clock; call with no argument for the real one (tests). */
export function setRestrictionClock(next?: () => number): void {
  clock = next ?? (() => Date.now());
  resetRestrictionNotices();
}

/** Forgets every queued notice and every dedupe stamp (tests, or a new run). */
export function resetRestrictionNotices(): void {
  queues.clear();
  lastAt.clear();
}

function keyOf(site: string, code: string): string {
  return `${site}\u0000${code}`;
}

/**
 * Queues one notice for a site. The same code within 30 seconds is one notice, so a throttled
 * loop does not bury the answer; a lifted restriction is always recorded.
 */
export function noteRestriction(site: string, draft: RestrictionDraft): RestrictionNotice {
  const notice: RestrictionNotice = {
    code: draft.code,
    restriction: draft.restriction,
    reason: draft.reason,
    overridable: draft.overridable ?? true,
    howToOverride: draft.howToOverride ?? "",
    plainEnglish: draft.plainEnglish,
  };
  const key = keyOf(site, notice.code);
  const now = clock();
  if (now - (lastAt.get(key) ?? -Infinity) < DEDUPE_MS) return notice;
  lastAt.set(key, now);
  const queue = queues.get(site) ?? [];
  queue.push(notice);
  while (queue.length > MAX_NOTICES) queue.shift();
  queues.set(site, queue);
  return notice;
}

/** The notices waiting for a site, without clearing them. */
export function pendingRestrictionNotices(site: string): RestrictionNotice[] {
  return [...(queues.get(site) ?? [])];
}

/** Takes the notices waiting for a site, clearing them (one tool answer owns each notice). */
export function takeRestrictionNotices(site?: string): RestrictionNotice[] {
  if (site === undefined) {
    const all = [...queues.values()].flat();
    queues.clear();
    return all;
  }
  const queue = queues.get(site) ?? [];
  queues.delete(site);
  return queue;
}

/**
 * The answer with `restrictionNotices` on it. An object keeps its shape; a list or a plain value
 * is wrapped as `{data, restrictionNotices}` (the same shape a bundle heal uses). No notices
 * means the answer is untouched.
 */
export function withRestrictionNotices(site: string | undefined, value: unknown): unknown {
  if (!site) return value;
  const notices = takeRestrictionNotices(site);
  if (!notices.length) return value;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const existing = Array.isArray(record.restrictionNotices)
      ? (record.restrictionNotices as RestrictionNotice[])
      : [];
    return { ...record, restrictionNotices: [...existing, ...notices] };
  }
  return { data: value, restrictionNotices: notices };
}

/**
 * Adds the waiting notices to a failure, in the same plain words the agent will relay. Returns
 * the error (a non-Error is wrapped), so callers can `throw appendRestrictionNotices(...)`.
 */
export function appendRestrictionNotices(site: string | undefined, error: unknown): Error {
  const target = error instanceof Error ? error : new Error(String(error));
  if (!site) return target;
  const notices = takeRestrictionNotices(site);
  if (!notices.length) return target;
  const lines = notices.map(
    (notice) =>
      `RestrictionNotices: ${notice.code} (${notice.restriction}) — ${notice.plainEnglish}` +
      (notice.overridable && notice.howToOverride
        ? ` Override: ${notice.howToOverride}`
        : " This one cannot be overridden."),
  );
  target.message = `${target.message}\n${lines.join("\n")}`;
  return target;
}
