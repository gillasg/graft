import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentVault, handleCredentialRequest, memorySecretStore } from "../dist/index.js";

const home = () => mkdtemp(join(tmpdir(), "auth-method-"));

test("an entry saved before sign-in methods existed reads as a password site", async () => {
  const dir = await home();
  await writeFile(
    join(dir, "agent-vault.json"),
    JSON.stringify({
      version: 1,
      entries: [
        {
          profile: "default",
          host: "old.example",
          username: "me@x.io",
          source: "agent",
          hasTotp: false,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
  );
  const [entry] = await new AgentVault(dir, memorySecretStore()).list();
  assert.equal(entry.authMethod, "password");
});

test("a Google or passwordless site is recorded with no password in the keychain", async () => {
  const dir = await home();
  const store = memorySecretStore();
  const vault = new AgentVault(dir, store);
  const entry = await vault.setMethod({
    host: "https://www.notion.so/login",
    username: "agent@gmail.com",
    authMethod: "google",
  });
  assert.equal(entry.host, "notion.so");
  assert.equal(entry.authMethod, "google");
  assert.equal(store.size(), 0, "no secret is stored for a Google sign-in");
  // The index on disk never holds a secret, only the method.
  const index = JSON.parse(await readFile(join(dir, "agent-vault.json"), "utf8"));
  assert.equal(index.entries[0].authMethod, "google");
  assert.equal(
    (await vault.logins(undefined, "https://notion.so/")).length,
    0,
    "no password login is offered",
  );
});

test("methods() names each saved account's method for exactly that host, newest first", async () => {
  const vault = new AgentVault(await home(), memorySecretStore());
  await vault.setMethod({ host: "a.example", username: "one", authMethod: "email-otp" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await vault.setMethod({ host: "a.example", username: "two", authMethod: "magic-link" });
  await vault.setMethod({ host: "b.example", username: "three", authMethod: "phone-only" });
  const methods = await vault.methods(undefined, "https://a.example/login");
  assert.deepEqual(
    methods.map((item) => [item.username, item.authMethod]),
    [
      ["two", "magic-link"],
      ["one", "email-otp"],
    ],
  );
  assert.deepEqual(await vault.methods("other-profile", "https://a.example/"), []);
});

test("saving a password marks the site as a password site and keeps a granted account granted", async () => {
  const dir = await home();
  const vault = new AgentVault(dir, memorySecretStore());
  await vault.setMethod({
    host: "c.example",
    username: "me",
    authMethod: "email-otp",
    source: "granted",
  });
  const entry = await vault.saveAgentLogin({
    url: "https://c.example/",
    username: "me",
    password: "pw",
  });
  assert.equal(entry.authMethod, "password");
  assert.equal(entry.source, "granted");
  const [login] = await vault.logins(undefined, "https://c.example/");
  assert.equal(login.authMethod, "password");
});

test("an unknown method is refused", async () => {
  const vault = new AgentVault(await home(), memorySecretStore());
  await assert.rejects(
    vault.setMethod({ host: "d.example", username: "me", authMethod: "sms" }),
    /INVALID_AUTH_METHOD/,
  );
});

test("the engine reads and records methods through credential requests", async () => {
  const dir = await home();
  const store = memorySecretStore();
  const saved = await handleCredentialRequest(
    {
      credential: "save-method",
      url: "https://e.example/",
      username: "g@gmail.com",
      authMethod: "google",
    },
    dir,
    store,
    "Work",
  );
  assert.deepEqual(saved, { saved: true, provider: "Agent Accounts" });
  const answer = await handleCredentialRequest(
    { credential: "methods", url: "https://e.example/signin" },
    dir,
    store,
    "Work",
  );
  assert.equal(answer.methods.length, 1);
  assert.equal(answer.methods[0].authMethod, "google");
  assert.equal(answer.methods[0].username, "g@gmail.com");
  const refused = await handleCredentialRequest(
    { credential: "save-method", url: "https://e.example/", username: "x", authMethod: "fax" },
    dir,
    store,
  );
  assert.equal(refused.saved, false);
});
