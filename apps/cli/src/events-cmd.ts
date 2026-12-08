import { watch } from "node:fs";
import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { eventLogPath, readEventLog, type GraftEventRecord } from "@graft/location";
import { dataDirectory } from "./client.js";

// `graft events`: the daemon's event log (routine firings, hand-offs and web notifications).
// --stream follows it with a file watch, not a poll: each new line prints as the daemon appends
// it, so a notification the extension reports reaches a script within milliseconds.

const KINDS = ["watcher", "listener", "webhook", "handoff", "notification"];

export interface EventsQuery {
  kind?: string | undefined;
  site?: string | undefined;
  after: number;
}

export function eventsQuery(args: Args): EventsQuery {
  const kind = flag(args, "kind");
  if (kind && !KINDS.includes(kind)) throw new Error(`--kind takes one of ${KINDS.join(", ")}`);
  return { kind, site: flag(args, "site"), after: Number(flag(args, "after") ?? 0) || 0 };
}

export function selectEvents(records: GraftEventRecord[], query: EventsQuery): GraftEventRecord[] {
  return records.filter(
    (record) =>
      record.cursor > query.after &&
      (!query.kind || record.kind === query.kind) &&
      (!query.site || record.site === query.site || record.site.endsWith(`.${query.site}`)),
  );
}

export function eventLine(record: GraftEventRecord): string {
  const value = record.value as { body?: unknown } | undefined;
  const body =
    record.kind === "notification" && typeof value?.body === "string" ? ` — ${value.body}` : "";
  return `${record.cursor}\t${record.firedAt}\t${record.kind}\t${record.site}\t${record.title}${body}`;
}

async function events(args: Args): Promise<number> {
  const directory = dataDirectory();
  const query = eventsQuery(args);
  const json = has(args, "json");
  const print = (record: GraftEventRecord): void => {
    process.stdout.write(`${json ? JSON.stringify(record) : eventLine(record)}\n`);
  };
  const all = selectEvents(await readEventLog(directory), query);
  const limit = Math.max(1, Number(flag(args, "limit") ?? 50) || 50);
  for (const record of has(args, "stream") ? all.slice(-10) : all.slice(-limit)) print(record);
  if (!has(args, "stream")) return 0;
  let cursor = Math.max(query.after, all.at(-1)?.cursor ?? 0);
  let reading = Promise.resolve();
  const drain = (): void => {
    reading = reading.then(async () => {
      const fresh = selectEvents(await readEventLog(directory), { ...query, after: cursor });
      for (const record of fresh) print(record);
      cursor = fresh.at(-1)?.cursor ?? cursor;
    });
  };
  const name = eventLogPath(directory).split(/[\\/]/).pop();
  const watcher = watch(directory, (_type, file) => {
    if (!file || String(file) === name) drain();
  });
  process.stderr.write("Streaming events. Ctrl+C stops.\n");
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => {
      watcher.close();
      resolve();
    });
  });
  return 0;
}

export function eventsCommand(): Command {
  return {
    name: "events",
    group: "Routines",
    summary: "routine firings, hand-offs and web notifications; --stream follows them live",
    help: `Usage: graft events [--stream] [--kind notification|watcher|listener|webhook|handoff]
                   [--site <host>] [--after <cursor>] [--limit 50] [--json]

Prints the daemon's event log, newest last. --stream keeps printing new events the moment they
are written (a file watch, no polling). Web notifications (Gmail, Slack, X, WhatsApp, broker
alerts) appear once they are turned on (Manage → Settings → Notification events, or ask Graft). A
routine with listen: {url: "<site or *>", type: "notification"} wakes on each matching one.`,
    run: (args) => events(args),
  };
}
