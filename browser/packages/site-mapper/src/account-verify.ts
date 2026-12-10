// Session keepalive + account verification contract. Before any write, the active session is
// checked against the account the caller expects: a typed, read-only whoami probe (one per
// site, behind the WhoAmIProbe interface) names the signed-in account, and a mismatch, an
// unverifiable identity, or an expired session blocks the write before it is sent. Liveness is
// only ever established with reads -- a mutation is never replayed to confirm a session is
// alive, and a guarded write runs exactly once.
//
// Expiry is forecast from cookie expiry (and keepalive timestamps) where the site offers it,
// so a caller can schedule a read-only keepalive ping before the session lapses and hand off
// to the human when it has. Nothing here stores credentials or guesses a re-login: an expired
// or mismatched session is a typed refusal, not a silent retry.

export interface WhoAmI {
  accountId?: string;
  handle?: string;
  username?: string;
  email?: string;
  displayName?: string;
}

export interface ExpectedAccount {
  accountId?: string;
  handle?: string;
  username?: string;
  email?: string;
}

/**
 * One site's read-only identity probe. `whoami` must only read (a viewer/me endpoint, a page
 * the session already opened): it is called before writes and as a keepalive ping, and the
 * contract is that it never performs a mutation.
 */
export interface WhoAmIProbe {
  readonly site: string;
  whoami(): Promise<WhoAmI>;
}

/** A cookie's expiry facts. Values are never needed here, only names and times. */
export interface CookieExpiryInput {
  name: string;
  domain?: string;
  /** Epoch seconds (CDP style), epoch milliseconds, an ISO string, or a Date. */
  expiresAt?: number | string | Date;
  /** A session cookie carries no expiry to forecast from. */
  session?: boolean;
}

export type SessionExpiryStatus = "ok" | "expiring" | "expired" | "unknown";

export interface SessionExpiryForecast {
  status: SessionExpiryStatus;
  expiresAt?: string;
  msUntilExpiry?: number;
  earliestCookie?: string;
  cookiesConsidered: number;
}

export type AccountVerificationStatus =
  "verified" | "expiring" | "mismatch" | "unverified" | "probe-failed" | "expired";

export interface AccountVerification {
  ok: boolean;
  status: AccountVerificationStatus;
  identity?: WhoAmI;
  expected?: ExpectedAccount;
  /** Expected fields whose value did not match the probed identity. */
  mismatches: string[];
  forecast?: SessionExpiryForecast;
  checkedAt: string;
  reason: string;
}

export interface VerifyAccountOptions {
  cookies?: readonly CookieExpiryInput[];
  /** A forecast this close to expiry reports "expiring". Default 15 minutes. */
  expiringWithinMs?: number;
  now?: number;
}

/** Thrown instead of writing when the active account is not the expected one. */
export class AccountVerifyError extends Error {
  readonly code = "ACCOUNT_VERIFY_FAILED";

  constructor(
    message: string,
    readonly verification: AccountVerification,
  ) {
    super(message);
    this.name = "AccountVerifyError";
  }
}

/* ---------------------------------------------------------------------- expiry forecast */

const DEFAULT_EXPIRING_WITHIN_MS = 15 * 60 * 1000;

/** Epoch milliseconds for a cookie expiry in any of the spellings jars use, or undefined. */
export function cookieExpiryMs(value: number | string | Date | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : undefined;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (!Number.isFinite(value) || value <= 0) return undefined;
  // Seconds are ~1.7e9 today and milliseconds ~1.7e12; the 1e10 line sits between them.
  return value >= 1e10 ? value : value * 1000;
}

/**
 * Forecasts session expiry from cookie expiries: the earliest finite expiry decides. All
 * session cookies (or none at all) forecast "unknown" -- there is nothing to count down from.
 */
export function forecastSessionExpiry(
  cookies: readonly CookieExpiryInput[],
  options: { expiringWithinMs?: number; now?: number } = {},
): SessionExpiryForecast {
  const now = options.now ?? Date.now();
  const within = options.expiringWithinMs ?? DEFAULT_EXPIRING_WITHIN_MS;
  let earliest: { at: number; name: string } | undefined;
  for (const cookie of cookies) {
    if (cookie.session) continue;
    const at = cookieExpiryMs(cookie.expiresAt);
    if (at === undefined) continue;
    if (!earliest || at < earliest.at) earliest = { at, name: cookie.name };
  }
  if (!earliest) return { status: "unknown", cookiesConsidered: cookies.length };
  const msUntilExpiry = earliest.at - now;
  const status: SessionExpiryStatus =
    msUntilExpiry <= 0 ? "expired" : msUntilExpiry <= within ? "expiring" : "ok";
  return {
    status,
    expiresAt: new Date(earliest.at).toISOString(),
    msUntilExpiry,
    earliestCookie: earliest.name,
    cookiesConsidered: cookies.length,
  };
}

/* ------------------------------------------------------------------- identity matching */

function normalHandle(value: string | undefined): string | undefined {
  const cleaned = value?.trim().replace(/^@+/, "").toLowerCase();
  return cleaned ? cleaned : undefined;
}

function normalEmail(value: string | undefined): string | undefined {
  const cleaned = value?.trim().toLowerCase();
  return cleaned ? cleaned : undefined;
}

function normalId(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned ? cleaned : undefined;
}

interface IdentityFields {
  accountId?: string;
  handle?: string;
  username?: string;
  email?: string;
}

function identityFields(identity: WhoAmI): IdentityFields {
  return {
    ...(normalId(identity.accountId) ? { accountId: normalId(identity.accountId) } : {}),
    ...(normalHandle(identity.handle) ? { handle: normalHandle(identity.handle) } : {}),
    ...(normalHandle(identity.username) ? { username: normalHandle(identity.username) } : {}),
    ...(normalEmail(identity.email) ? { email: normalEmail(identity.email) } : {}),
  };
}

function expectedFields(expected: ExpectedAccount): IdentityFields {
  return {
    ...(normalId(expected.accountId) ? { accountId: normalId(expected.accountId) } : {}),
    ...(normalHandle(expected.handle) ? { handle: normalHandle(expected.handle) } : {}),
    ...(normalHandle(expected.username) ? { username: normalHandle(expected.username) } : {}),
    ...(normalEmail(expected.email) ? { email: normalEmail(expected.email) } : {}),
  };
}

/** Expected fields the probed identity does not carry, or carries differently. */
function mismatchedFields(expected: ExpectedAccount, identity: WhoAmI): string[] {
  const wanted = expectedFields(expected);
  const actual = identityFields(identity);
  // A handle expectation may be answered by a username and vice versa: sites spell the same
  // field both ways, and the probe is allowed either.
  const handleActual = actual.handle ?? actual.username;
  const usernameActual = actual.username ?? actual.handle;
  const pairs: [keyof IdentityFields, string | undefined][] = [
    ["accountId", actual.accountId],
    ["handle", handleActual],
    ["username", usernameActual],
    ["email", actual.email],
  ];
  return pairs
    .filter(([field, actualValue]) => wanted[field] !== undefined && wanted[field] !== actualValue)
    .map(([field]) => field);
}

function hasIdentity(identity: WhoAmI): boolean {
  return Object.keys(identityFields(identity)).length > 0 || Boolean(identity.displayName?.trim());
}

/**
 * Probes who is signed in (one read) and compares it with the expected account. Never throws
 * for a mismatch or a failed probe: the returned verification says which, and `ok` is false.
 */
export async function verifyAccount(
  probe: WhoAmIProbe,
  expected?: ExpectedAccount,
  options: VerifyAccountOptions = {},
): Promise<AccountVerification> {
  const now = options.now ?? Date.now();
  const forecast = forecastOf(options, now);
  const base = verificationBase(expected, forecast, now);
  if (forecast?.status === "expired")
    return {
      ...base,
      ok: false,
      status: "expired",
      mismatches: [],
      reason: `the session forecast already expired (${forecast.earliestCookie ?? "a cookie"} expired at ${forecast.expiresAt}); sign in again before writing`,
    };
  const probed = await probeIdentity(probe);
  if ("failure" in probed)
    return { ...base, ok: false, status: "probe-failed", mismatches: [], reason: probed.failure };
  const identity = probed.identity;
  return classifyIdentity(probe, identity, expected, forecast, base);
}

interface VerificationBase {
  expected?: ExpectedAccount;
  forecast?: SessionExpiryForecast;
  checkedAt: string;
}

function forecastOf(options: VerifyAccountOptions, now: number): SessionExpiryForecast | undefined {
  if (options.cookies === undefined) return undefined;
  return forecastSessionExpiry(options.cookies, {
    expiringWithinMs: options.expiringWithinMs,
    now,
  });
}

function verificationBase(
  expected: ExpectedAccount | undefined,
  forecast: SessionExpiryForecast | undefined,
  now: number,
): VerificationBase {
  return {
    ...(expected ? { expected } : {}),
    ...(forecast ? { forecast } : {}),
    checkedAt: new Date(now).toISOString(),
  };
}

async function probeIdentity(
  probe: WhoAmIProbe,
): Promise<{ identity: WhoAmI } | { failure: string }> {
  try {
    return { identity: await probe.whoami() };
  } catch (error) {
    return {
      failure:
        `the whoami probe for ${probe.site} failed (${messageOf(error)}); ` +
        `the account is unverified, so no write is sent`,
    };
  }
}

function classifyIdentity(
  probe: WhoAmIProbe,
  identity: WhoAmI,
  expected: ExpectedAccount | undefined,
  forecast: SessionExpiryForecast | undefined,
  base: VerificationBase,
): AccountVerification {
  if (!hasIdentity(identity))
    return {
      ...base,
      ok: false,
      status: "unverified",
      identity,
      mismatches: [],
      reason: `the whoami probe for ${probe.site} returned no account identity; the account is unverified, so no write is sent`,
    };
  const mismatches = expected ? mismatchedFields(expected, identity) : [];
  if (mismatches.length)
    return {
      ...base,
      ok: false,
      status: "mismatch",
      identity,
      mismatches,
      reason:
        `the active ${probe.site} account does not match the expected account ` +
        `(${mismatches.join(", ")} differ); no write is sent to the wrong account`,
    };
  const expiring = forecast?.status === "expiring";
  return {
    ...base,
    ok: true,
    status: expiring ? "expiring" : "verified",
    identity,
    mismatches: [],
    reason: verifiedReason(identity, forecast, expiring),
  };
}

function verifiedReason(
  identity: WhoAmI,
  forecast: SessionExpiryForecast | undefined,
  expiring: boolean,
): string {
  const who = identity.handle ?? identity.username ?? identity.accountId ?? "the active account";
  return expiring
    ? `active account verified as ${who}, but the session expires at ${forecast?.expiresAt}; keepalive soon`
    : `active account verified as ${who}`;
}

/** `verifyAccount` as a gate: resolves only when `ok`, else throws the typed refusal. */
export async function assertVerifiedAccount(
  probe: WhoAmIProbe,
  expected?: ExpectedAccount,
  options: VerifyAccountOptions & { blockOnExpiring?: boolean } = {},
): Promise<AccountVerification> {
  const verification = await verifyAccount(probe, expected, options);
  const blocked =
    !verification.ok || (options.blockOnExpiring === true && verification.status === "expiring");
  if (!blocked) return verification;
  throw new AccountVerifyError(`ACCOUNT_VERIFY_FAILED: ${verification.reason}`, verification);
}

/**
 * Verify, then write exactly once. A failed verification throws before the write is invoked at
 * all, and a write failure propagates as-is: the mutation is never replayed to check liveness
 * or to retry, because the first attempt may already have landed.
 */
export async function guardWriteWithAccountVerify<T>(options: {
  probe: WhoAmIProbe;
  expected?: ExpectedAccount;
  write: () => Promise<T>;
  cookies?: readonly CookieExpiryInput[];
  expiringWithinMs?: number;
  blockOnExpiring?: boolean;
  now?: number;
}): Promise<T> {
  await assertVerifiedAccount(options.probe, options.expected, {
    cookies: options.cookies,
    expiringWithinMs: options.expiringWithinMs,
    blockOnExpiring: options.blockOnExpiring,
    now: options.now,
  });
  return options.write();
}

/* ------------------------------------------------------------------------- keepalive */

export interface KeepalivePlan {
  forecast: SessionExpiryForecast;
  /** When the next ping is due (earliest of interval-from-last-ping and expiry minus lead). */
  dueAt?: string;
  msUntilDue?: number;
  /** True when the forecast is already expired: hand off to the human instead of pinging. */
  expired: boolean;
}

export interface PlanKeepaliveOptions {
  cookies?: readonly CookieExpiryInput[];
  lastKeepaliveAt?: number;
  /** Ping at least this often while the session is alive. */
  intervalMs: number;
  /** Ping this long before the forecast expiry, whichever comes first. */
  leadMs?: number;
  now?: number;
  expiringWithinMs?: number;
}

/** Plans the next read-only keepalive ping from the expiry forecast and the last ping time. */
export function planKeepalive(options: PlanKeepaliveOptions): KeepalivePlan {
  const now = options.now ?? Date.now();
  const forecast = forecastSessionExpiry(options.cookies ?? [], {
    expiringWithinMs: options.expiringWithinMs,
    now,
  });
  const lead = options.leadMs ?? 5 * 60 * 1000;
  const candidates: number[] = [];
  if (options.lastKeepaliveAt !== undefined)
    candidates.push(options.lastKeepaliveAt + options.intervalMs);
  if (forecast.expiresAt !== undefined) candidates.push(Date.parse(forecast.expiresAt) - lead);
  const due = candidates.length ? Math.min(...candidates) : undefined;
  return {
    forecast,
    ...(due !== undefined
      ? { dueAt: new Date(due).toISOString(), msUntilDue: Math.max(0, due - now) }
      : {}),
    expired: forecast.status === "expired",
  };
}

/** Schedules one callback; returns an opaque handle only the scheduler can cancel. */
export type KeepaliveScheduler = (delayMs: number, run: () => void | Promise<void>) => unknown;

export const timerKeepaliveScheduler: KeepaliveScheduler = (delayMs, run) =>
  setTimeout(() => void run(), Math.max(0, delayMs));

export interface ScheduledKeepalive {
  plan: KeepalivePlan;
  handle: unknown;
  /** Runs the ping now (the same read-only callback the scheduler will run). */
  pingNow(): Promise<boolean>;
}

/**
 * Schedules a read-only keepalive ping through the caller's scheduler. The ping is the probe's
 * whoami -- a read, never a mutation. When the session forecast is already expired nothing is
 * scheduled and `onExpired` reports it: that is a human handoff, not a ping.
 */
export async function scheduleSessionKeepalive(options: {
  probe?: WhoAmIProbe;
  ping?: () => Promise<unknown>;
  cookies?: readonly CookieExpiryInput[];
  lastKeepaliveAt?: number;
  intervalMs: number;
  leadMs?: number;
  expiringWithinMs?: number;
  now?: number;
  scheduler: KeepaliveScheduler;
  onExpired?: (plan: KeepalivePlan) => void | Promise<void>;
  onPinged?: (at: number) => void | Promise<void>;
}): Promise<ScheduledKeepalive> {
  const now = options.now ?? Date.now();
  const plan = planKeepalive({
    cookies: options.cookies,
    lastKeepaliveAt: options.lastKeepaliveAt,
    intervalMs: options.intervalMs,
    leadMs: options.leadMs,
    expiringWithinMs: options.expiringWithinMs,
    now,
  });
  const runPing = async (): Promise<boolean> => {
    if (options.ping) await options.ping();
    else if (options.probe) await options.probe.whoami();
    else throw new Error("scheduleSessionKeepalive needs a probe or a ping");
    await options.onPinged?.(options.now ?? Date.now());
    return true;
  };
  if (plan.expired) {
    await options.onExpired?.(plan);
    return { plan, handle: undefined, pingNow: async () => false };
  }
  const delay = plan.msUntilDue ?? options.intervalMs;
  const handle = options.scheduler(delay, () => void runPing().catch(() => undefined));
  return { plan, handle, pingNow: runPing };
}

/* --------------------------------------------------------------- X viewer payload example */

/**
 * The X-shaped example of a whoami adapter: reads the viewer object out of an X GraphQL
 * response (`data.viewer.user_results.result`, with the flat mock spellings as fallbacks) and
 * adapts a caller-supplied read into a WhoAmIProbe. The probe performs no mutation; whoever
 * supplies `readViewer` owns making that call a read.
 */
export function xWhoAmIProbe(
  readViewer: () => Promise<unknown>,
): WhoAmIProbe & { fromPayload(payload: unknown): WhoAmI } {
  return {
    site: "x.com",
    whoami: async () => xIdentityFromViewerPayload(await readViewer()),
    fromPayload: (payload: unknown) => xIdentityFromViewerPayload(payload),
  };
}

/** Extracts a WhoAmI from an X viewer payload (nested GraphQL or flat), or {} when absent. */
export function xIdentityFromViewerPayload(payload: unknown): WhoAmI {
  const user = viewerUser(payload);
  if (!user) return {};
  const core = recordAt(user, "core") ?? {};
  const legacy = recordAt(user, "legacy") ?? {};
  const accountId = textAt(user, ["rest_id", "id"]);
  const handle =
    textAt(core, ["screen_name"]) ??
    textAt(legacy, ["screen_name"]) ??
    textAt(user, ["screen_name", "username", "handle"]);
  const email = textAt(user, ["email"]);
  const displayName = textAt(core, ["name"]) ?? textAt(legacy, ["name"]) ?? textAt(user, ["name"]);
  return {
    ...(accountId ? { accountId } : {}),
    ...(handle ? { handle } : {}),
    ...(email ? { email } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

function viewerUser(payload: unknown): Record<string, unknown> | undefined {
  const paths: string[][] = [
    ["data", "viewer", "user_results", "result"],
    ["viewer", "user_results", "result"],
    ["data", "viewer"],
    ["data", "me"],
    ["viewer"],
    ["me"],
  ];
  for (const path of paths) {
    const node = dig(payload, path);
    if (node) return node;
  }
  return isRecord(payload) ? payload : undefined;
}

function dig(value: unknown, path: readonly string[]): Record<string, unknown> | undefined {
  let current: unknown = value;
  for (const part of path) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return isRecord(current) ? current : undefined;
}

function recordAt(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = record[key];
  return isRecord(value) ? value : undefined;
}

function textAt(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
