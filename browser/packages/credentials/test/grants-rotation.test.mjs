import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { changePasswordUrl, newPassword, PasswordRotation, VaultGrants } from "../dist/index.js";

const dir = () => mkdtemp(join(tmpdir(), "grants-"));

test("grants default to always and cap releases per hour", async () => {
  let now = 1_000_000;
  const grants = new VaultGrants(
    await dir(),
    { maxReleasesPerHour: 2, maxReleasesPerDay: 3 },
    () => now,
  );
  assert.deepEqual(await grants.release("a.com"), { ok: true });
  assert.deepEqual(await grants.release("a.com"), { ok: true });
  assert.deepEqual(await grants.release("a.com"), { ok: false, reason: "hour-cap" });
  now += 3_600_001;
  assert.deepEqual(await grants.release("a.com"), { ok: true });
  assert.deepEqual(await grants.release("a.com"), { ok: false, reason: "day-cap" });
});

test("once, turn and deny decisions are honoured and audited without secrets", async () => {
  const grants = new VaultGrants(await dir());
  await grants.set("b.com", "once");
  assert.equal((await grants.release("b.com")).ok, true);
  assert.deepEqual(await grants.release("b.com"), { ok: false, reason: "once-used" });
  await grants.set("c.com", "turn", "t1");
  assert.equal((await grants.release("c.com", "t1")).ok, true);
  assert.deepEqual(await grants.release("c.com", "t2"), { ok: false, reason: "turn-ended" });
  await grants.set("d.com", "deny");
  assert.deepEqual(await grants.release("d.com"), { ok: false, reason: "deny" });
  const audit = await grants.audit();
  assert.ok(audit.length >= 7);
  for (const entry of audit)
    assert.deepEqual(
      Object.keys(entry)
        .sort()
        .filter((k) => !["at", "host", "event", "decision", "reason"].includes(k)),
      [],
    );
  await assert.rejects(grants.set("e.com", "sometimes"), /INVALID_GRANT/);
});

test("change-password URL follows only a same-site https redirect", async () => {
  const reply = (status, location) => async () =>
    new Response(null, { status, headers: location ? { location } : {} });
  assert.equal(
    await changePasswordUrl("https://x.com/login", reply(302, "/settings/password")),
    "https://x.com/settings/password",
  );
  assert.equal(await changePasswordUrl("https://x.com", reply(302, "https://evil.com/pw")), null);
  assert.equal(await changePasswordUrl("https://x.com", reply(404)), null);
  assert.equal(
    await changePasswordUrl("https://x.com", reply(200)),
    "https://x.com/.well-known/change-password",
  );
});

test("rotation saves the new password only on confirm and restores on rollback", async () => {
  let saved = "old-pass";
  const store = { current: async () => saved, save: async (value) => void (saved = value) };
  const ok = new PasswordRotation(store);
  ok.resolved("https://x.com/pw");
  const { oldPassword, newPassword: next } = await ok.begin({ maxLength: 24 });
  assert.equal(oldPassword, "old-pass");
  assert.equal(saved, "old-pass");
  await ok.confirm();
  assert.equal(saved, next);
  assert.equal(ok.state, "confirmed");
  const bad = new PasswordRotation(store);
  bad.resolved("https://x.com/pw");
  await bad.begin();
  await bad.rollback();
  assert.equal(saved, next);
  assert.equal(bad.state, "rolled-back");
  await assert.rejects(bad.confirm(), /ROTATION_STATE/);
  assert.throws(() => new PasswordRotation(store).resolved(null), /NO_CHANGE_PAGE/);
});

test("new passwords honour length rules and mix character sets", () => {
  const value = newPassword({ passwordRules: "minlength: 30; maxlength: 40" });
  assert.ok(value.length >= 30 && value.length <= 40);
  assert.match(value, /[a-z]/);
  assert.match(value, /[A-Z]/);
  assert.match(value, /\d/);
  assert.ok(newPassword({ maxLength: 12 }).length <= 12);
});
