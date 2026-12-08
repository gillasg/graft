import assert from "node:assert/strict";
import test from "node:test";
import { eventLine, selectEvents } from "../dist/events-cmd.js";

const records = [
  {
    cursor: 1,
    kind: "watcher",
    routineId: "r",
    site: "shop.test",
    title: "Price",
    value: 1,
    firedAt: "t",
  },
  {
    cursor: 2,
    kind: "notification",
    routineId: "",
    site: "mail.google.com",
    title: "New mail",
    value: { body: "From Ana" },
    firedAt: "t",
  },
];

test("graft events filters by kind, site (subdomains too) and cursor", () => {
  assert.deepEqual(
    selectEvents(records, { kind: "notification", after: 0 }).map((r) => r.cursor),
    [2],
  );
  assert.deepEqual(
    selectEvents(records, { site: "google.com", after: 0 }).map((r) => r.cursor),
    [2],
  );
  assert.deepEqual(
    selectEvents(records, { after: 1 }).map((r) => r.cursor),
    [2],
  );
  assert.match(eventLine(records[1]), /notification\tmail\.google\.com\tNew mail — From Ana$/);
});
