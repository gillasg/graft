import type Database from "better-sqlite3";

// One set of SQLite settings for every Graft database, and the upkeep that keeps a long-running
// daemon's files small: WAL with a bounded journal, a checkpoint that truncates the WAL, the query
// planner's own `optimize`, and a VACUUM only when a large share of the file is free pages.

/** WAL, a 5 s busy wait, NORMAL sync (safe with WAL) and a WAL that cannot grow past 64 MB. */
export function tuneDatabase(database: Database.Database): void {
  database.pragma("journal_mode = WAL");
  database.pragma("busy_timeout = 5000");
  database.pragma("synchronous = NORMAL");
  database.pragma("wal_autocheckpoint = 1000");
  database.pragma(`journal_size_limit = ${64 * 1024 * 1024}`);
}

export interface HygieneReport {
  checkpointed: boolean;
  vacuumed: boolean;
  freePages: number;
  pages: number;
}

function shouldVacuum(
  report: HygieneReport,
  options: { vacuumShare?: number; minFreePages?: number },
): boolean {
  const share = options.vacuumShare ?? 0.25;
  const minimum = options.minFreePages ?? 256;
  return report.freePages >= minimum && report.freePages >= report.pages * share;
}

/**
 * Checkpoints and truncates the WAL, runs `optimize`, and VACUUMs when at least `vacuumShare` of
 * the pages are free (and there are enough of them to matter). Never throws: a busy database
 * just skips this round.
 */
export function maintainDatabase(
  database: Database.Database,
  options: { vacuumShare?: number; minFreePages?: number; optimize?: boolean } = {},
): HygieneReport {
  const report: HygieneReport = { checkpointed: false, vacuumed: false, freePages: 0, pages: 0 };
  if (!database.open || database.readonly) return report;
  try {
    const [row] = database.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number }>;
    report.checkpointed = !row || row.busy === 0;
    if (options.optimize !== false) database.pragma("optimize");
    report.pages = Number(database.pragma("page_count", { simple: true })) || 0;
    report.freePages = Number(database.pragma("freelist_count", { simple: true })) || 0;
    if (shouldVacuum(report, options)) {
      database.exec("VACUUM");
      database.pragma("wal_checkpoint(TRUNCATE)");
      report.vacuumed = true;
    }
  } catch {
    // SQLITE_BUSY or a read transaction still open: try again next round.
  }
  return report;
}
