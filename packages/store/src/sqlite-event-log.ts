import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { maintainDatabase, tuneDatabase } from "./sqlite-hygiene.js";

// The daemon's append-only event log ("Bayside"). Each daemon that opens it claims a new epoch;
// every append checks, in the same transaction, that its epoch is still the newest. A daemon that
// lost the data directory to a newer one (a takeover, a stalled owner replaced) is fenced out: its
// late writes fail instead of interleaving with the new owner's. Rows are never updated (a trigger
// refuses it); only the oldest rows past the retention cap are dropped.

export interface EventRecord {
  seq: number;
  epoch: number;
  at: number;
  kind: string;
  body: unknown;
}

export class StaleEpochError extends Error {
  readonly code = "STALE_EPOCH";
  constructor(epoch: number, current: number) {
    super(`Event log epoch ${epoch} was fenced by epoch ${current}`);
  }
}

const MAX_BODY = 64 * 1024;

export class SqliteEventLog {
  readonly epoch: number;
  private readonly database: Database.Database;
  private readonly maxRows: number;
  private appended = 0;

  constructor(directory: string, options: { maxRows?: number; file?: string } = {}) {
    mkdirSync(directory, { recursive: true });
    this.maxRows = Math.max(100, options.maxRows ?? 100_000);
    this.database = new Database(join(directory, options.file ?? "graft-events.sqlite"));
    tuneDatabase(this.database);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS epochs (epoch INTEGER PRIMARY KEY, pid INTEGER NOT NULL, started_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, epoch INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_kind ON events(kind, seq);
      CREATE TRIGGER IF NOT EXISTS events_append_only BEFORE UPDATE ON events
        BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
    `);
    this.epoch = this.database
      .transaction(() => {
        const row = this.database.prepare("SELECT MAX(epoch) AS epoch FROM epochs").get() as {
          epoch: number | null;
        };
        const next = (row.epoch ?? 0) + 1;
        this.database
          .prepare("INSERT INTO epochs(epoch, pid, started_at) VALUES (?, ?, ?)")
          .run(next, process.pid, Date.now());
        return next;
      })
      .immediate();
  }

  /** The newest epoch claimed by any daemon. */
  currentEpoch(): number {
    const row = this.database.prepare("SELECT MAX(epoch) AS epoch FROM epochs").get() as {
      epoch: number | null;
    };
    return row.epoch ?? 0;
  }

  /** Appends one event under this log's epoch; throws StaleEpochError once a newer one exists. */
  append(kind: string, body: unknown = {}): number {
    let text = JSON.stringify(body ?? {});
    if (text.length > MAX_BODY) text = JSON.stringify({ truncated: true, bytes: text.length });
    const seq = this.database
      .transaction(() => {
        const current = this.currentEpoch();
        if (current !== this.epoch) throw new StaleEpochError(this.epoch, current);
        return Number(
          this.database
            .prepare("INSERT INTO events(epoch, at, kind, body) VALUES (?, ?, ?, ?)")
            .run(this.epoch, Date.now(), kind.slice(0, 120), text).lastInsertRowid,
        );
      })
      .immediate();
    if (++this.appended % 1_000 === 0) this.prune();
    return seq;
  }

  /** Events after `since` (a seq), oldest first, optionally of one kind. */
  read(options: { since?: number; kind?: string; limit?: number } = {}): EventRecord[] {
    const limit = Math.min(Math.max(1, options.limit ?? 200), 5_000);
    const rows = (
      options.kind
        ? this.database
            .prepare(
              "SELECT seq, epoch, at, kind, body FROM events WHERE seq > ? AND kind = ? ORDER BY seq LIMIT ?",
            )
            .all(options.since ?? 0, options.kind, limit)
        : this.database
            .prepare(
              "SELECT seq, epoch, at, kind, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
            )
            .all(options.since ?? 0, limit)
    ) as Array<Omit<EventRecord, "body"> & { body: string }>;
    return rows.map((row) => ({ ...row, body: JSON.parse(row.body) as unknown }));
  }

  /** Drops the oldest rows past the cap. Returns how many were dropped. */
  prune(): number {
    const row = this.database.prepare("SELECT MAX(seq) AS seq FROM events").get() as {
      seq: number | null;
    };
    const cut = (row.seq ?? 0) - this.maxRows;
    if (cut <= 0) return 0;
    return this.database.prepare("DELETE FROM events WHERE seq <= ?").run(cut).changes;
  }

  /** Prune, then checkpoint, optimize and (when worth it) vacuum. */
  maintain(): ReturnType<typeof maintainDatabase> {
    this.prune();
    return maintainDatabase(this.database);
  }

  close(): void {
    if (!this.database.open) return;
    maintainDatabase(this.database, { vacuumShare: 1.1, optimize: false });
    this.database.close();
  }
}
