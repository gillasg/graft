// Once a host answers with a bot wall or a throttle, the next request waits: the cooldown is
// shared by every fetch in the session, so one chat cannot keep hammering a host that another
// chat already found blocked.
import assert from "node:assert/strict";
import test from "node:test";
import { HostIncidentLog, hostIncidents, hostOf } from "../dist/portal-cooldown.js";

test("a WAF block starts a two-minute cooldown, then clears", () => {
  let now = 10_000;
  const log = new HostIncidentLog(() => now);
  const incident = log.note(
    { code: "WAF_CHALLENGE", vendor: "f5", reason: "F5 answered", retryable: false },
    "https://portal.example.gov.in/form",
  );
  assert.equal(incident.host, "portal.example.gov.in");
  assert.equal(incident.kind, "WAF_CHALLENGE");
  assert.equal(log.remaining("portal.example.gov.in"), 120_000);
  assert.throws(
    () => log.assertClear("portal.example.gov.in"),
    (error) => {
      assert.match(error.message, /^WAF_CHALLENGE: .*cooling down for 120s/);
      assert.match(error.message, /Next: await bu\.handoff/);
      return true;
    },
  );
  // Another host is clear.
  assert.doesNotThrow(() => log.assertClear("elsewhere.example"));
  now += 120_001;
  assert.doesNotThrow(() => log.assertClear("portal.example.gov.in"));
  assert.equal(log.list().length, 0);
});

test("a CAPTCHA waits longer, and a Retry-After is honoured", () => {
  let now = 0;
  const log = new HostIncidentLog(() => now);
  log.note(
    { code: "CAPTCHA_REQUIRED", reason: "human check", retryable: false },
    "captcha.example",
  );
  assert.equal(log.remaining("captcha.example"), 300_000);
  now = 0;
  const rate = new HostIncidentLog(() => now);
  rate.note(
    { code: "RATE_LIMITED", reason: "throttled", retryable: true, retryAfterMs: 90_000 },
    "rate.example",
  );
  assert.equal(rate.remaining("rate.example"), 90_000);
  assert.match(rate.hint("rate.example"), /wait 90s/);
});

test("hosts are compared as bare names, and the engine log is resettable", () => {
  assert.equal(hostOf("https://A.Example.COM/x"), "a.example.com");
  assert.equal(hostOf("a.example.com"), "a.example.com");
  hostIncidents.reset();
  hostIncidents.note(
    { code: "WAF_CHALLENGE", reason: "wall", retryable: false },
    "www.example.com",
  );
  assert.equal(hostIncidents.list("example.com").length, 0);
  assert.equal(hostIncidents.list("www.example.com").length, 1);
  hostIncidents.reset();
});
