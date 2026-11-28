import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleCredentialRequest, memorySecretStore } from "../packages/credentials/dist/index.js";

// What the engine sends on a successful sign-up (site, username, password) lands in the Agent
// Password Manager, and the answer never carries the value back.
test("a login the agent made is saved to Agent Accounts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "credentials-save-"));
  const store = memorySecretStore();
  const request = {
    credential: "save",
    url: "https://example.com/login",
    username: "me@example.com",
    password: "vault-password-42",
    name: "Example",
    source: "agent",
  };
  const answer = await handleCredentialRequest(request, directory, store);
  assert.deepEqual(answer, { saved: true, provider: "Agent Accounts" });
  const login = await handleCredentialRequest(
    { credential: "login", url: "https://example.com/" },
    directory,
    store,
  );
  assert.equal(login.logins[0].password, "vault-password-42");
  assert.ok(!JSON.stringify(answer).includes("vault-password-42"));
});

test("no keychain: the save says so without echoing the password", async () => {
  const directory = await mkdtemp(join(tmpdir(), "credentials-save-"));
  const answer = await handleCredentialRequest(
    {
      credential: "save",
      url: "https://example.com/login",
      username: "me",
      password: "vault-password-42",
      source: "agent",
    },
    directory,
    memorySecretStore(false),
  );
  assert.deepEqual(answer, { saved: false, provider: null, error: "KEYCHAIN_UNAVAILABLE" });
  assert.ok(!JSON.stringify(answer).includes("vault-password-42"));
});
