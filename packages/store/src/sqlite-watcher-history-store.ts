import type Database from "better-sqlite3";

// Watcher check time series, in the product store's own SQLite database (graft.sqlite).
// Every watcher (routine) check records its scalar fields here, so a price history can be
// queried long after the pin on home has moved on. Queries are bounded by default and built
// only from fixed SQL fragments with bound parameters: no caller value is ever interpolated
// into the SQL text.
//
// Retention: rows are kept until pruned explicitly (prune(), or deleting the database).
// Routine deletion is soft (deleted_at) and deliberately retains history, matching how run
// history is retained. There is no automatic background prune.

export const WATCHER_HISTORY_DEFAULT_LIMIT = 100;
export const WATCHER_HISTORY_MAX_LIMIT = 1000;
const MAX_TEXT = 500;
const MAX_FIELDS = 50;
const NUMERIC_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export interface WatcherHistoryPointInput {
  watcherId: string;
  site?: string | null;
  field: string;
  /** Epoch milliseconds. */
  ts: number;
  value?: unknown;
  met?: boolean;
  error?: string | null;
}

export interface WatcherHistoryPoint {
  id: number;
  watcherId: string;
  site: string | null;
  field: string;
  /** Epoch milliseconds. */
  ts: number;
  valueNum: number | null;
  valueText: string | null;
  met: boolean;
  error: string | null;
}

export interface WatcherHistoryQuery {
  watcherId?: string;
  site?: string;
  /** Recorded field/key to filter by (for example "price"). */
  field?: string;
  /** Inclusive lower bound, epoch ms. */
  sinceMs?: number;
  /** Exclusive upper bound, epoch ms: points at exactly untilMs belong to the next range. */
  untilMs?: number;
  /** Newest N points in range, returned oldest first. Bounded like limit. */
  lastN?: number;
  /** Raw points cap. Defaults to 100, clamped to 1000. */
  limit?: number;
  /** When set (> 0), aggregate into buckets of this many milliseconds instead of raw points. */
  bucketMs?: number;
}

export interface WatcherHistoryBucket {
  /** Epoch ms of the bucket start: floor(ts / bucketMs) * bucketMs. */
  bucketStart: number;
  count: number;
  numericCount: number;
  min: number | null;
  max: number | null;
  mean: number | null;
}

export type WatcherHistoryResult =
  | { kind: "points"; points: WatcherHistoryPoint[] }
  | { kind: "buckets"; bucketMs: number; buckets: WatcherHistoryBucket[] };

interface Row {
  id: number;
  watcher_id: string;
  site: string | null;
  field: string;
  ts: number;
  value_num: number | null;
  value_text: string | null;
  met: number;
  error: string | null;
}

export class SqliteWatcherHistoryStore {
  constructor(private readonly database: Database.Database) {}

  recordPoint(point: WatcherHistoryPointInput): void {
    if (!point.watcherId) throw new Error("watcherId is required.");
    if (!Number.isSafeInteger(point.ts) || point.ts < 0)
      throw new Error("ts must be a non-negative integer (epoch ms).");
    const { num, text } = scalarValue(point.value);
    this.database
      .prepare(
        `INSERT INTO watcher_history (watcher_id, site, field, ts, value_num, value_text, met, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        point.watcherId,
        point.site ?? null,
        clip(point.field || "value", 100),
        point.ts,
        num,
        text,
        point.met ? 1 : 0,
        point.error ? clip(point.error, MAX_TEXT) : null,
      );
  }

  /**
   * Records one watcher check: each scalar field of an object value becomes a point under its
   * key, a scalar value becomes the "value" field, and an error becomes one "value" point
   * carrying the error. Bounded: at most MAX_FIELDS points, texts clipped.
   */
  recordCheck(
    watcherId: string,
    check: { met: boolean; value?: unknown; error?: string },
    options: { ts?: number; site?: string | null } = {},
  ): number {
    const ts = options.ts ?? Date.now();
    const site = options.site ?? null;
    const base = { watcherId, site, ts, met: check.met };
    if (check.error) {
      this.recordPoint({ ...base, field: "value", error: check.error });
      return 1;
    }
    const value = check.value;
    if (Array.isArray(value)) {
      let written = 0;
      for (const item of value) {
        if (written >= MAX_FIELDS) break;
        this.recordPoint({ ...base, field: "value", value: item });
        written += 1;
      }
      return written;
    }
    if (value && typeof value === "object") {
      let written = 0;
      for (const [field, item] of Object.entries(value)) {
        if (written >= MAX_FIELDS) break;
        this.recordPoint({ ...base, field, value: item });
        written += 1;
      }
      return written;
    }
    this.recordPoint({ ...base, field: "value", value });
    return 1;
  }

  history(query: WatcherHistoryQuery = {}): WatcherHistoryResult {
    const { clauses, params } = where(query);
    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    if (query.bucketMs !== undefined) {
      const bucketMs = boundedInteger(query.bucketMs, "bucketMs", 1, Number.MAX_SAFE_INTEGER);
      const limit = boundedLimit(query.limit);
      const rows = this.database
        .prepare(
          `SELECT CAST(ts / ? AS INTEGER) * ? AS bucket_start, COUNT(*) AS count,
                  COUNT(value_num) AS numeric_count, MIN(value_num) AS min_value,
                  MAX(value_num) AS max_value, AVG(value_num) AS mean_value
           FROM watcher_history ${whereSql}
           GROUP BY bucket_start ORDER BY bucket_start ASC LIMIT ?`,
        )
        .all(bucketMs, bucketMs, ...params, limit) as Array<{
        bucket_start: number;
        count: number;
        numeric_count: number;
        min_value: number | null;
        max_value: number | null;
        mean_value: number | null;
      }>;
      return {
        kind: "buckets",
        bucketMs,
        buckets: rows.map((row) => ({
          bucketStart: row.bucket_start,
          count: row.count,
          numericCount: row.numeric_count,
          min: row.min_value,
          max: row.max_value,
          mean: row.mean_value,
        })),
      };
    }
    const columns = "id, watcher_id, site, field, ts, value_num, value_text, met, error";
    if (query.lastN !== undefined) {
      const limit = boundedLimit(query.lastN, query.limit);
      const rows = this.database
        .prepare(
          `SELECT ${columns} FROM watcher_history ${whereSql}
           ORDER BY ts DESC, id DESC LIMIT ?`,
        )
        .all(...params, limit) as Row[];
      return { kind: "points", points: rows.reverse().map(toPoint) };
    }
    const limit = boundedLimit(query.limit);
    const rows = this.database
      .prepare(
        `SELECT ${columns} FROM watcher_history ${whereSql}
         ORDER BY ts ASC, id ASC LIMIT ?`,
      )
      .all(...params, limit) as Row[];
    return { kind: "points", points: rows.map(toPoint) };
  }

  /** Deletes points older than olderThanMs (ts < olderThanMs). Returns rows deleted. */
  prune(olderThanMs: number, watcherId?: string): number {
    if (!Number.isSafeInteger(olderThanMs) || olderThanMs < 0)
      throw new Error("olderThanMs must be a non-negative integer (epoch ms).");
    const result = watcherId
      ? this.database
          .prepare("DELETE FROM watcher_history WHERE ts < ? AND watcher_id = ?")
          .run(olderThanMs, watcherId)
      : this.database.prepare("DELETE FROM watcher_history WHERE ts < ?").run(olderThanMs);
    return result.changes;
  }
}

function where(query: WatcherHistoryQuery): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.watcherId !== undefined) {
    clauses.push("watcher_id = ?");
    params.push(query.watcherId);
  }
  if (query.site !== undefined) {
    clauses.push("site = ?");
    params.push(query.site);
  }
  if (query.field !== undefined) {
    clauses.push("field = ?");
    params.push(query.field);
  }
  if (query.sinceMs !== undefined) {
    clauses.push("ts >= ?");
    params.push(boundedInteger(query.sinceMs, "sinceMs", 0, Number.MAX_SAFE_INTEGER));
  }
  if (query.untilMs !== undefined) {
    clauses.push("ts < ?");
    params.push(boundedInteger(query.untilMs, "untilMs", 0, Number.MAX_SAFE_INTEGER));
  }
  if (query.sinceMs !== undefined && query.untilMs !== undefined && query.sinceMs >= query.untilMs)
    throw new Error("sinceMs must be before untilMs.");
  return { clauses, params };
}

function boundedLimit(value: number | undefined, fallback?: number): number {
  const wanted = value ?? fallback ?? WATCHER_HISTORY_DEFAULT_LIMIT;
  if (!Number.isSafeInteger(wanted) || wanted < 1)
    throw new Error(`limit must be an integer between 1 and ${WATCHER_HISTORY_MAX_LIMIT}.`);
  // Over-max asks clamp to the cap: the reply is bounded no matter what is requested.
  return Math.min(wanted, WATCHER_HISTORY_MAX_LIMIT);
}

function boundedInteger(value: number, label: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  return value;
}

function scalarValue(value: unknown): { num: number | null; text: string | null } {
  if (value === null || value === undefined) return { num: null, text: null };
  if (typeof value === "number")
    return Number.isFinite(value)
      ? { num: value, text: clip(String(value), MAX_TEXT) }
      : { num: null, text: clip(String(value), MAX_TEXT) };
  if (typeof value === "boolean") return { num: value ? 1 : 0, text: value ? "true" : "false" };
  if (typeof value === "string") {
    const trimmed = value.trim();
    return {
      num: NUMERIC_TEXT.test(trimmed) ? Number(trimmed) : null,
      text: clip(value, MAX_TEXT),
    };
  }
  return { num: null, text: clip(JSON.stringify(value) ?? String(value), MAX_TEXT) };
}

function toPoint(row: Row): WatcherHistoryPoint {
  return {
    id: row.id,
    watcherId: row.watcher_id,
    site: row.site,
    field: row.field,
    ts: row.ts,
    valueNum: row.value_num,
    valueText: row.value_text,
    met: row.met === 1,
    error: row.error,
  };
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}
