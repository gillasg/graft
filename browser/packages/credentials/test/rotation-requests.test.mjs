import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentVault, handleCredentialRequest, isCredentialRequest } from "../dist/index.js";

function memoryStore() {
  const items = new Map();
  const key = (item) => `${item.service}|${item.account}`;
  return {
    status: async () => ({ available: true }),
    set: async (item, secret) => void items.set(key(item), secret),
    get: async (item) => items.get(key(item)),
    delete: async (item) => void items.delete(key(item)),
  };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "rotation-"));
  const store = memoryStore();
  const vault = new AgentVault(dir, store);
  await vault.saveAgentLogin({ url: "https://shop.test/", username: "maya", password: "old-pass" });
  const ask = (request) => handleCredentialRequest(request, dir, store);
  const current = async () => (await vault.logins(undefined, "https://shop.test/"))[0]?.password;
  return { ask, current };
}

const begin = {
  credential: "rotation-begin",
  url: "https://shop.test/account",
  changeUrl: "https://shop.test/settings/password",
};

test("rotation requests are credential requests", () => {
  assert.equal(isCredentialRequest(begin), true);
  assert.equal(isCredentialRequest({ credential: "rotation-finish", url: "https://a.test" }), true);
});

test("confirm saves the pending password; the old one is returned for the form", async () => {
  const { ask, current } = await setup();
  const started = await ask(begin);
  assert.equal(started.started, true);
  assert.equal(started.oldPassword, "old-pass");
  assert.notEqual(started.newPassword, "old-pass");
  // Pending: nothing saved yet, and a second rotation on the same site waits.
  assert.equal(await current(), "old-pass");
  assert.deepEqual(await ask(begin), { started: false, error: "ROTATION_BUSY" });
  const done = await ask({ credential: "rotation-finish", url: begin.url, ok: true });
  assert.deepEqual(done, { finished: true, state: "confirmed" });
  assert.equal(await current(), started.newPassword);
});

test("rollback keeps the old password and a second finish is a no-op", async () => {
  const { ask, current } = await setup();
  await ask(begin);
  const done = await ask({ credential: "rotation-finish", url: begin.url, ok: false });
  assert.deepEqual(done, { finished: true, state: "rolled-back" });
  assert.equal(await current(), "old-pass");
  assert.deepEqual(await ask({ credential: "rotation-finish", url: begin.url, ok: true }), {
    finished: false,
    state: "idle",
  });
});

test("no saved login: nothing starts", async () => {
  const { ask } = await setup();
  assert.deepEqual(await ask({ ...begin, url: "https://other.test/" }), {
    started: false,
    error: "NO_SAVED_LOGIN",
  });
});
