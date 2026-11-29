import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OsKeychain } from "../dist/index.js";

// A real round trip through this machine's own keychain (macOS Keychain, Windows DPAPI, Linux
// Secret Service), with no stand-in. Only when GRAFT_LIVE_KEYCHAIN_TEST=1, so an ordinary test
// run never touches the keychain or pops a prompt. CI turns it on for Windows and macOS.

const live = process.env.GRAFT_LIVE_KEYCHAIN_TEST === "1";

test("the real OS keychain stores, returns and clears a secret", { skip: !live }, async () => {
  delete process.env.GRAFT_KEYCHAIN_HELPER;
  const directory = await mkdtemp(join(tmpdir(), "graft-live-keychain-"));
  const store = new OsKeychain({ directory });
  const item = {
    service: "graft-ci-smoke",
    account: `ci-${process.pid}-${randomBytes(6).toString("hex")}`,
  };
  const secret = JSON.stringify({
    kind: "oauth",
    accessToken: "ya29.a0-live_smoke",
    refreshToken: "1//0g-refresh",
    expiresAt: Date.now() + 3_600_000,
    clientSecret: `quote" back\\slash $dollar 'single' ünïcødé & <tag> %PATH%`,
  });
  try {
    const status = await store.status();
    assert.equal(status.available, true, `keychain unavailable: ${status.detail ?? ""}`);
    await store.set(item, secret);
    assert.equal(await store.get(item), secret);
    await store.set(item, "plain-app-password");
    assert.equal(await store.get(item), "plain-app-password");
    await store.delete(item);
    assert.equal(await store.get(item), undefined);
  } finally {
    await store.delete(item).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});
