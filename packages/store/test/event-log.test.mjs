import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { SqliteEventLog, StaleEpochError, maintainDatabase, tuneDatabase } from "../dist/index.js";

test("each daemon claims a new epoch and an older one is fenced out", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-events-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = new SqliteEventLog(directory);
  assert.equal(first.epoch, 1);
  const seq = first.append("core.start", { pid: 1 });
  const second = new SqliteEventLog(directory);
  assert.equal(second.epoch, 2);
  assert.throws(() => first.append("late"), StaleEpochError);
  second.append("decision", { model: "x" });
  const events = second.read();
  assert.deepEqual(
    events.map((event) => [event.epoch, event.kind]),
    [
      [1, "core.start"],
      [2, "decision"],
    ],
  );
  assert.equal(second.read({ since: seq, kind: "decision" }).length, 1);
  first.close();
  second.close();
});

test("events are append-only and pruned past the cap", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-events-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = new SqliteEventLog(directory, { maxRows: 100 });
  for (let index = 0; index < 150; index += 1) log.append("tick", { index });
  assert.equal(log.prune(), 50);
  assert.equal(log.read({ limit: 500 }).length, 100);
  log.close();
  const raw = new Database(join(directory, "graft-events.sqlite"));
  assert.throws(() => raw.prepare("UPDATE events SET kind = 'x'").run(), /append-only/);
  raw.close();
});

test("upkeep checkpoints the WAL and vacuums a mostly empty file", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-hygiene-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = new Database(join(directory, "x.sqlite"));
  tuneDatabase(database);
  assert.equal(database.pragma("journal_mode", { simple: true }), "wal");
  database.exec("CREATE TABLE t (v TEXT)");
  const insert = database.prepare("INSERT INTO t VALUES (?)");
  database.transaction(() => {
    for (let index = 0; index < 2000; index += 1) insert.run("x".repeat(1000));
  })();
  database.exec("DELETE FROM t");
  const report = maintainDatabase(database, { minFreePages: 10 });
  assert.equal(report.checkpointed, true);
  assert.equal(report.vacuumed, true);
  assert.equal(Number(database.pragma("freelist_count", { simple: true })), 0);
  database.close();
});
