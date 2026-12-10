import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AccountVerifyError,
  assertVerifiedAccount,
  cookieExpiryMs,
  forecastSessionExpiry,
  guardWriteWithAccountVerify,
  planKeepalive,
  runRecipe,
  scheduleSessionKeepalive,
  validateRecipe,
  verifyAccount,
  xIdentityFromViewerPayload,
  xWhoAmIProbe,
} from "../dist/index.js";

process.env.SITE_TO_API_HOME = mkdtempSync(join(tmpdir(), "account-verify-"));

const T0 = Date.parse("2026-12-09T00:00:00.000Z");
const ADA = { accountId: "42", handle: "Ada", email: "Ada@Example.com" };

/** A read-only mock probe: whoami counts reads; there is deliberately no write surface. */
function mockProbe(identity, { fail } = {}) {
  const probe = {
    site: "example.com",
    reads: 0,
    whoami: async () => {
      probe.reads += 1;
      if (fail) throw fail;
      return identity;
    },
  };
  return probe;
}

test("a matching identity verifies, with handle and email compared normalized", async () => {
  const probe = mockProbe(ADA);
  const verification = await verifyAccount(
    probe,
    { handle: "@ada", email: "ada@example.com" },
    { now: T0 },
  );
  assert.equal(verification.ok, true);
  assert.equal(verification.status, "verified");
  assert.deepEqual(verification.identity, ADA);
  assert.equal(probe.reads, 1, "exactly one read-only probe");
});

test("an identity mismatch blocks the write before it is sent", async () => {
  const probe = mockProbe({ accountId: "7", handle: "mallory" });
  let mutations = 0;
  await assert.rejects(
    guardWriteWithAccountVerify({
      probe,
      expected: { handle: "ada" },
      write: async () => {
        mutations += 1;
        return "written";
      },
    }),
    (error) => {
      assert.ok(error instanceof AccountVerifyError);
      assert.equal(error.code, "ACCOUNT_VERIFY_FAILED");
      assert.equal(error.verification.status, "mismatch");
      assert.deepEqual(error.verification.mismatches, ["handle"]);
      return true;
    },
  );
  assert.equal(mutations, 0, "the mutation was never invoked");
});

test("a failed probe and an identity-less probe also block the write", async () => {
  for (const probe of [mockProbe(null, { fail: new Error("signed out") }), mockProbe({})]) {
    let mutations = 0;
    await assert.rejects(
      guardWriteWithAccountVerify({
        probe,
        expected: { handle: "ada" },
        write: async () => {
          mutations += 1;
        },
      }),
      (error) => error instanceof AccountVerifyError,
    );
    assert.equal(mutations, 0);
  }
  const failed = await verifyAccount(mockProbe(null, { fail: new Error("401") }), {
    handle: "ada",
  });
  assert.equal(failed.status, "probe-failed");
  assert.match(failed.reason, /whoami probe/);
});

test("a write runs exactly once after verification, and a failure is never replayed", async () => {
  const probe = mockProbe(ADA);
  let calls = 0;
  const ok = await guardWriteWithAccountVerify({
    probe,
    expected: { accountId: "42" },
    write: async () => {
      calls += 1;
      return "done";
    },
  });
  assert.equal(ok, "done");
  assert.equal(calls, 1);
  assert.equal(probe.reads, 1);

  const failingProbe = mockProbe(ADA);
  let failingCalls = 0;
  await assert.rejects(
    guardWriteWithAccountVerify({
      probe: failingProbe,
      expected: { accountId: "42" },
      write: async () => {
        failingCalls += 1;
        throw new Error("submit outcome unknown");
      },
    }),
    /submit outcome unknown/,
  );
  assert.equal(failingCalls, 1, "the mutation is never replayed to confirm liveness");
  assert.equal(failingProbe.reads, 1, "no second probe stands in for a read-back of the write");
});

test("cookie expiry forecasts ok, expiring, expired and unknown", () => {
  const hour = 3600_000;
  assert.equal(cookieExpiryMs((T0 + hour) / 1000), T0 + hour, "epoch seconds");
  assert.equal(cookieExpiryMs(T0 + hour), T0 + hour, "epoch milliseconds");
  assert.equal(cookieExpiryMs(new Date(T0 + hour).toISOString()), T0 + hour, "ISO string");

  const cookies = [
    { name: "session", session: true },
    { name: "auth_token", expiresAt: (T0 + 2 * hour) / 1000 },
    { name: "ct0", expiresAt: (T0 + 30 * 60_000) / 1000 },
  ];
  const soon = forecastSessionExpiry(cookies, { now: T0 });
  assert.equal(soon.status, "ok");
  assert.equal(soon.earliestCookie, "ct0", "the earliest finite expiry decides");
  assert.equal(soon.msUntilExpiry, 30 * 60_000);
  assert.equal(
    forecastSessionExpiry(cookies, { now: T0, expiringWithinMs: hour }).status,
    "expiring",
  );
  assert.equal(forecastSessionExpiry(cookies, { now: T0 + hour }).status, "expired");
  assert.equal(
    forecastSessionExpiry([{ name: "s", session: true }], { now: T0 }).status,
    "unknown",
    "session cookies carry nothing to forecast from",
  );
});

test("an expired forecast surfaces in the verification and blocks the write", async () => {
  const probe = mockProbe(ADA);
  const cookies = [{ name: "auth_token", expiresAt: (T0 - 1000) / 1000 }];
  const verification = await verifyAccount(probe, { handle: "ada" }, { cookies, now: T0 });
  assert.equal(verification.ok, false);
  assert.equal(verification.status, "expired");
  assert.equal(verification.forecast.status, "expired");
  assert.equal(verification.forecast.earliestCookie, "auth_token");
  assert.match(verification.reason, /expired/);

  let mutations = 0;
  await assert.rejects(
    guardWriteWithAccountVerify({
      probe: mockProbe(ADA),
      expected: { handle: "ada" },
      cookies,
      now: T0,
      write: async () => {
        mutations += 1;
      },
    }),
    (error) => error instanceof AccountVerifyError && error.verification.status === "expired",
  );
  assert.equal(mutations, 0);
});

test("an expiring session verifies marked, and blocks only when the caller asks", async () => {
  const cookies = [{ name: "auth_token", expiresAt: (T0 + 5 * 60_000) / 1000 }];
  const verification = await verifyAccount(mockProbe(ADA), { handle: "ada" }, { cookies, now: T0 });
  assert.equal(verification.ok, true);
  assert.equal(verification.status, "expiring");

  let mutations = 0;
  await assert.rejects(
    assertVerifiedAccount(
      mockProbe(ADA),
      { handle: "ada" },
      { cookies, now: T0, blockOnExpiring: true },
    ),
    (error) => error instanceof AccountVerifyError,
  );
  const written = await guardWriteWithAccountVerify({
    probe: mockProbe(ADA),
    expected: { handle: "ada" },
    cookies,
    now: T0,
    write: async () => {
      mutations += 1;
      return "written anyway";
    },
  });
  assert.equal(written, "written anyway");
  assert.equal(mutations, 1);
});

test("keepalive planning pings by interval or before expiry, whichever is sooner", () => {
  const cookies = [{ name: "auth_token", expiresAt: (T0 + 2 * 3600_000) / 1000 }];
  const byInterval = planKeepalive({ cookies, lastKeepaliveAt: T0, intervalMs: 3600_000, now: T0 });
  assert.equal(byInterval.dueAt, new Date(T0 + 3600_000).toISOString());
  assert.equal(byInterval.msUntilDue, 3600_000);
  const byExpiry = planKeepalive({
    cookies,
    lastKeepaliveAt: T0,
    intervalMs: 90 * 60_000,
    leadMs: 30 * 60_000,
    now: T0,
  });
  assert.equal(byExpiry.dueAt, new Date(T0 + 90 * 60_000).toISOString(), "expiry minus lead wins");
  assert.equal(byExpiry.expired, false);
});

test("the scheduled keepalive is a read-only whoami ping, scheduled through the caller's timer", async () => {
  const probe = mockProbe(ADA);
  const scheduled = [];
  const keepalive = await scheduleSessionKeepalive({
    probe,
    cookies: [{ name: "auth_token", expiresAt: (T0 + 2 * 3600_000) / 1000 }],
    lastKeepaliveAt: T0,
    intervalMs: 3600_000,
    now: T0,
    scheduler: (delayMs, run) => {
      scheduled.push({ delayMs, run });
      return scheduled.length;
    },
  });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delayMs, 3600_000);
  assert.equal(keepalive.plan.dueAt, new Date(T0 + 3600_000).toISOString());
  await scheduled[0].run();
  assert.equal(probe.reads, 1, "the ping read whoami once and mutated nothing");
});

test("an already-expired session schedules nothing and hands off instead", async () => {
  let scheduledCalls = 0;
  let handedOff = null;
  const keepalive = await scheduleSessionKeepalive({
    probe: mockProbe(ADA),
    cookies: [{ name: "auth_token", expiresAt: (T0 - 1000) / 1000 }],
    intervalMs: 3600_000,
    now: T0,
    scheduler: () => {
      scheduledCalls += 1;
    },
    onExpired: (plan) => {
      handedOff = plan;
    },
  });
  assert.equal(scheduledCalls, 0);
  assert.ok(handedOff?.expired);
  assert.equal(await keepalive.pingNow(), false, "an expired session is never pinged into life");
});

test("the X viewer adapter reads identity from nested and flat payloads", async () => {
  const nested = {
    data: {
      viewer: {
        user_results: {
          result: {
            rest_id: "42",
            core: { screen_name: "ada", name: "Ada Lovelace" },
            legacy: { screen_name: "ignored", name: "Ignored" },
          },
        },
      },
    },
  };
  assert.deepEqual(xIdentityFromViewerPayload(nested), {
    accountId: "42",
    handle: "ada",
    displayName: "Ada Lovelace",
  });
  assert.deepEqual(xIdentityFromViewerPayload({ id: 7, username: "bob", email: "b@x.test" }), {
    accountId: "7",
    handle: "bob",
    email: "b@x.test",
  });
  const probe = xWhoAmIProbe(async () => nested);
  const verification = await verifyAccount(probe, { handle: "ada", accountId: "42" });
  assert.equal(verification.ok, true);
});

test("a write recipe's verifyBeforeWrite hook refuses before any mutation is sent", async () => {
  const definition = validateRecipe({
    name: "save-item",
    site: "example.com",
    strategies: [{ kind: "api", operation: "Save" }],
    write: { operation: "Save", receipt: "params" },
  });
  let mutations = 0;
  await assert.rejects(
    runRecipe({
      site: "example.com",
      recipe: definition,
      inputs: { id: 5 },
      trackHealth: false,
      host: {
        write: async () => {
          mutations += 1;
        },
        verifyBeforeWrite: async () =>
          assertVerifiedAccount(mockProbe({ handle: "mallory" }), { handle: "ada" }),
      },
    }),
    (error) => error instanceof AccountVerifyError && error.verification.status === "mismatch",
  );
  assert.equal(mutations, 0);
});
