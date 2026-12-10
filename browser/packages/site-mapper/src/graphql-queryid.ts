// Generalized GraphQL queryId self-healing, the `bird` pattern without bird's site baked in:
// some GraphQL endpoints address an operation by a short rotating id in the URL path
// (`/graphql/<queryId>/<operationName>`) or a persisted-query parameter, and that id rotates
// whenever the site deploys. The site's own JS bundles carry the current mapping, so a heal
// scrapes them (fetch-only: the caller supplies bundle text, nothing here executes it), caches
// operationName -> queryId for 24 hours, and on an unknown-id 404 refreshes exactly once and
// retries exactly once. A stale cache entry is still used, but marked stale; a second failure
// is a typed error, never a loop. This complements bundle-heal's persisted-sha256 rebinds:
// that one rebinds a mapped operation's hash; this one tracks the queryId vocabulary itself.
//
// No site's current ids are ever embedded here: every mapping comes from a bundle at run time.

import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeAtomic } from "./registry.js";

export const QUERYID_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface QueryIdMapping {
  operationName: string;
  queryId: string;
  /** Bundle the mapping was scraped from (its URL or file name). */
  source: string;
  /** sha256 of that bundle's text, so a cache entry names the exact bundle it came from. */
  bundleHash: string;
}

export interface QueryIdCacheEntry {
  queryId: string;
  source: string;
  bundleHash: string;
  /** ISO timestamp of the scrape that produced this entry. */
  scrapedAt: string;
}

export interface QueryIdCache {
  version: 1;
  entries: Record<string, QueryIdCacheEntry>;
}

export interface QueryIdLookup {
  operationName: string;
  queryId?: string;
  entry?: QueryIdCacheEntry;
  /** True when the entry is older than the 24h TTL (still usable, but marked). */
  stale: boolean;
  ageMs?: number;
}

/** The one typed failure a refresh can end in: scraped (or not) once, retried (or not) once. */
export class QueryIdRefreshFailedError extends Error {
  readonly code = "GRAPHQL_QUERYID_REFRESH_FAILED";
  readonly refreshAttempts = 1;

  constructor(
    message: string,
    readonly operationName: string,
    readonly attemptedQueryId?: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "QueryIdRefreshFailedError";
  }
}

/* ------------------------------------------------------------------------- scraping */

const OPERATION_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const QUERY_ID = /^[A-Za-z0-9_-]{8,128}$/;
// queryId and operationName written as a pair, in either order, with any quote style a
// minifier or JSON encoder uses. The two fields must sit close together, so unrelated
// literals in the same bundle do not pair up by accident.
const PAIR_FIRST =
  /queryId["'`]?\s*[:=]\s*["'`]([A-Za-z0-9_-]{8,128})["'`](?:(?![;{}])[\s\S]){0,120}?operationName["'`]?\s*[:=]\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]/g;
const PAIR_SECOND =
  /operationName["'`]?\s*[:=]\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`](?:(?![;{}])[\s\S]){0,120}?queryId["'`]?\s*[:=]\s*["'`]([A-Za-z0-9_-]{8,128})["'`]/g;
// The id as a path segment next to the operation name: /graphql/<queryId>/<operationName>,
// or the <operationName>/<queryId> order some clients use.
const PATH_FIRST = /\/([A-Za-z0-9_-]{8,128})\/([A-Za-z_][A-Za-z0-9_]*)(?=["'`)\s,;]|$)/g;
const GRAPHQL_PATH = /graphql/i;

/** sha256 hex of a bundle's text: the provenance stamp a cache entry carries. */
export function bundleHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function validPair(operationName: string, queryId: string): boolean {
  return OPERATION_NAME.test(operationName) && QUERY_ID.test(queryId) && !queryId.includes("EXPR");
}

/**
 * Scrapes operationName -> queryId mappings from bundle texts ([source, text] pairs, the same
 * shape the bundle reader produces). Exact duplicates collapse; an operation the bundles map
 * to two different ids is reported twice so the caller can refuse to guess between them.
 */
export function scrapeQueryIds(bundles: Iterable<readonly [string, string]>): QueryIdMapping[] {
  const found = new Map<string, QueryIdMapping>();
  for (const [source, text] of bundles) {
    const hash = bundleHash(text);
    for (const mapping of mappingsIn(text, source, hash)) {
      const key = `${mapping.operationName}|${mapping.queryId}`;
      if (!found.has(key)) found.set(key, mapping);
    }
  }
  return [...found.values()].sort((a, b) => a.operationName.localeCompare(b.operationName));
}

function mappingsIn(text: string, source: string, hash: string): QueryIdMapping[] {
  const out: QueryIdMapping[] = [];
  const add = (operationName: string | undefined, queryId: string | undefined): void => {
    if (!operationName || !queryId || !validPair(operationName, queryId)) return;
    out.push({ operationName, queryId, source, bundleHash: hash });
  };
  for (const match of text.matchAll(PAIR_FIRST)) add(match[2], match[1]);
  for (const match of text.matchAll(PAIR_SECOND)) add(match[1], match[2]);
  for (const match of text.matchAll(PATH_FIRST)) {
    // A path pair only counts next to a GraphQL route, so /users/<id>/settings never qualifies:
    // the characters just before the pair must mention graphql within the same string.
    const before = text.slice(Math.max(0, (match.index ?? 0) - 80), match.index ?? 0);
    if (GRAPHQL_PATH.test(before) || GRAPHQL_PATH.test(match[0] ?? "")) add(match[2], match[1]);
  }
  return out;
}

/* ---------------------------------------------------------------------------- cache */

export function emptyQueryIdCache(): QueryIdCache {
  return { version: 1, entries: {} };
}

/**
 * Records scraped mappings into a cache, stamping each with the bundle it came from and the
 * scrape time. An operation scraped to two different ids in one pass is ambiguous: it is
 * skipped (and any older entry kept) rather than guessed.
 */
export function recordQueryIds(
  cache: QueryIdCache,
  mappings: readonly QueryIdMapping[],
  now: number = Date.now(),
): QueryIdCache {
  const byOperation = new Map<string, Set<string>>();
  for (const mapping of mappings) {
    const ids = byOperation.get(mapping.operationName) ?? new Set<string>();
    ids.add(mapping.queryId);
    byOperation.set(mapping.operationName, ids);
  }
  const entries = { ...cache.entries };
  const scrapedAt = new Date(now).toISOString();
  for (const mapping of mappings) {
    if ((byOperation.get(mapping.operationName)?.size ?? 0) > 1) continue;
    entries[mapping.operationName] = {
      queryId: mapping.queryId,
      source: mapping.source,
      bundleHash: mapping.bundleHash,
      scrapedAt,
    };
  }
  return { version: 1, entries };
}

/** Looks an operation up. Past the 24h TTL the entry still answers, marked `stale: true`. */
export function lookupQueryId(
  cache: QueryIdCache,
  operationName: string,
  now: number = Date.now(),
): QueryIdLookup {
  const entry = cache.entries[operationName];
  if (!entry) return { operationName, stale: false };
  const ageMs = Math.max(0, now - Date.parse(entry.scrapedAt));
  return {
    operationName,
    queryId: entry.queryId,
    entry,
    stale: !Number.isFinite(ageMs) || ageMs > QUERYID_CACHE_TTL_MS,
    ageMs,
  };
}

export async function loadQueryIdCache(path: string): Promise<QueryIdCache> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as QueryIdCache;
    if (!parsed || typeof parsed !== "object" || !parsed.entries) return emptyQueryIdCache();
    return { version: 1, entries: parsed.entries };
  } catch {
    return emptyQueryIdCache();
  }
}

export async function saveQueryIdCache(path: string, cache: QueryIdCache): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, JSON.stringify(cache, null, 2) + "\n", 0o600);
}

/* ------------------------------------------------------------------ refresh-once call */

export interface QueryIdResolverDeps {
  loadCache(): Promise<QueryIdCache>;
  saveCache(cache: QueryIdCache): Promise<void>;
  /** Fetches fresh bundle texts ([source, text] pairs). Fetch-only: no bundle is executed. */
  scrapeBundles(): Promise<Iterable<readonly [string, string]>>;
  /** Tells an unknown-queryId refusal from any other failure. Defaults to `isQueryId404`. */
  isUnknownQueryId?(error: unknown): boolean;
  now?(): number;
}

/** The refusal a rotated queryId produces: HTTP 404, or the persisted-query miss spellings. */
export function isQueryId404(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  if (record.status === 404 || record.response?.status === 404) return true;
  const code = typeof record.code === "string" ? record.code : "";
  if (/^(HTTP_404|QUERYID_NOT_FOUND|PERSISTED_QUERY_NOT_FOUND)$/.test(code)) return true;
  const message = error instanceof Error ? error.message : "";
  return /answered HTTP 404\b|HTTP_404|query ?id (?:unknown|not found|invalid)|unknown query ?id|PersistedQueryNotFound|persisted ?query not found/i.test(
    message,
  );
}

async function refreshOnce(
  operationName: string,
  deps: QueryIdResolverDeps,
): Promise<{ cache: QueryIdCache; lookup: QueryIdLookup }> {
  const now = deps.now ?? Date.now;
  const bundles = await deps.scrapeBundles();
  const mappings = scrapeQueryIds(bundles);
  const current = await deps.loadCache();
  const cache = recordQueryIds(current, mappings, now());
  await deps.saveCache(cache).catch(() => undefined);
  return { cache, lookup: lookupQueryId(cache, operationName, now()) };
}

/**
 * Calls with the cached queryId (stale-marked entries included). On an unknown-id refusal it
 * rescrapes the bundles once, records what it found, and retries once with the fresh id; a
 * missing or unchanged mapping, or a second refusal, ends in QueryIdRefreshFailedError.
 * Exactly one scrape and one retry per call, never a loop. Non-404 failures pass through.
 */
export async function callWithQueryIdRefresh<T>(options: {
  operationName: string;
  call: (queryId: string | undefined) => Promise<T>;
  deps: QueryIdResolverDeps;
}): Promise<T> {
  const { operationName, call, deps } = options;
  const now = deps.now ?? Date.now;
  const known = (error: unknown): boolean => (deps.isUnknownQueryId ?? isQueryId404)(error);
  const cached = lookupQueryId(await deps.loadCache(), operationName, now());
  let firstError: unknown;
  try {
    return await call(cached.queryId);
  } catch (error) {
    if (!known(error)) throw error;
    firstError = error;
  }
  let refreshed: QueryIdLookup;
  try {
    refreshed = (await refreshOnce(operationName, deps)).lookup;
  } catch (error) {
    throw new QueryIdRefreshFailedError(
      `GRAPHQL_QUERYID_REFRESH_FAILED: ${operationName} was refused with a stale or unknown ` +
        `queryId and the bundle scrape failed (${messageOf(error)}); not retrying again`,
      operationName,
      cached.queryId,
      firstError,
    );
  }
  if (!refreshed.queryId || refreshed.queryId === cached.queryId)
    throw new QueryIdRefreshFailedError(
      `GRAPHQL_QUERYID_REFRESH_FAILED: ${operationName} was refused, and one bundle scrape ` +
        (refreshed.queryId
          ? `returned the same queryId (${refreshed.queryId})`
          : `found no queryId for ${operationName}`) +
        `; not retrying`,
      operationName,
      cached.queryId,
      firstError,
    );
  try {
    return await call(refreshed.queryId);
  } catch (error) {
    throw new QueryIdRefreshFailedError(
      `GRAPHQL_QUERYID_REFRESH_FAILED: ${operationName} was refused again after one refresh ` +
        `(${messageOf(error)}); not retrying again`,
      operationName,
      refreshed.queryId,
      error,
    );
  }
}

/**
 * Resolves the queryId to call with, scraping once only when the cache has no entry at all.
 * A stale entry resolves as-is with `stale: true` (the caller decides whether to freshen it);
 * scraping on staleness alone would re-read every bundle on every call past day one.
 */
export async function resolveQueryId(
  operationName: string,
  deps: QueryIdResolverDeps,
): Promise<QueryIdLookup> {
  const now = deps.now ?? Date.now;
  const cache = await deps.loadCache();
  const lookup = lookupQueryId(cache, operationName, now());
  if (lookup.queryId !== undefined) return lookup;
  return (await refreshOnce(operationName, deps)).lookup;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
