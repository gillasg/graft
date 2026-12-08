import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { readEventLog } from "@graft/location";
import {
  isNotificationRoutine,
  notificationMatches,
  readWebNotification,
  receiveWebNotification,
} from "../dist/web-notifications.js";
import { isLive } from "../dist/routine-listen.js";

const routine = (url, extra = {}) => ({
  listen: { url, type: "notification" },
  enabled: true,
  deletedAt: null,
  ...extra,
});

test("a web notification is read from untrusted data: origin from the URL, text capped", () => {
  const read = readWebNotification({
    url: "https://mail.google.com/mail/u/0/#inbox",
    title: "  New   mail ",
    body: "x".repeat(5000),
    via: "worker",
  });
  assert.equal(read.origin, "https://mail.google.com");
  assert.equal(read.title, "New mail");
  assert.equal(read.body.length, 2000);
  assert.equal(read.via, "worker");
  assert.equal(readWebNotification({ url: "chrome://settings", title: "x" }), undefined);
  assert.equal(readWebNotification({ url: "https://a.test", title: "", body: "" }), undefined);
});

test("notification routines match by site part or *, and are never response listeners", () => {
  const event = { url: "https://app.slack.com/client/T1", origin: "https://app.slack.com" };
  assert.ok(notificationMatches(routine("slack.com"), event));
  assert.ok(notificationMatches(routine("*"), event));
  assert.ok(!notificationMatches(routine("mail.google.com"), event));
  assert.ok(!notificationMatches(routine("*", { enabled: false }), event));
  assert.ok(!notificationMatches({ ...routine("*"), listen: { url: "*" } }, event));
  assert.ok(isNotificationRoutine(routine("*")));
  assert.equal(isLive(routine("slack.com")), false);
  assert.equal(isLive({ listen: { url: "/api/messages" } }), true);
});

test("a received notification wakes routines first, then lands in the event log scrubbed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "graft-notifications-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const woken = [];
  const started = performance.now();
  let wokeAfter = Infinity;
  const result = await receiveWebNotification(
    {
      dataDirectory: dir,
      wake: (n) => (woken.push(n), (wokeAfter = performance.now() - started), 2),
    },
    { url: "https://x.com/notifications", title: "Your code", body: "Login code 551234" },
  );
  assert.ok(wokeAfter < 50, "routines wake within 50 ms, before the disk write");
  assert.deepEqual(result, { recorded: true, woke: 2, cursor: 1 });
  assert.equal(woken[0].origin, "https://x.com");
  const [record] = await readEventLog(dir);
  assert.equal(record.kind, "notification");
  assert.equal(record.site, "x.com");
  assert.ok(!JSON.stringify(record).includes("551234"));
});
