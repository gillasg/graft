import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleCredentialRequest, isCredentialRequest } from "../dist/index.js";

test("Graft keeps no passwords: a login request finds none and a save keeps nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "no-store-"));
  const login = await handleCredentialRequest(
    { credential: "login", url: "https://a.example" },
    dir,
  );
  assert.deepEqual(login, { provider: null, error: "NO_SAVED_LOGIN", logins: [] });
  const saved = await handleCredentialRequest(
    { credential: "save", url: "https://a.example", username: "u", password: "p", source: "agent" },
    dir,
  );
  assert.deepEqual(saved, { saved: false, provider: null });
  assert.deepEqual(await readdir(dir), []);
  assert.deepEqual(
    await handleCredentialRequest({ credential: "totp", url: "https://a.example", id: "x" }, dir),
    { code: null },
  );
});

test("removed requests (inbox, password change) are no longer credential requests", () => {
  for (const credential of ["inbox-code", "inbox-link", "rotation-begin", "change-password-url"])
    assert.equal(isCredentialRequest({ credential, url: "https://a.example" }), false);
});
