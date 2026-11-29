import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleCredentialRequest, memorySecretStore } from "../dist/index.js";

// Batch 3 (IMDb): the sign-up ran on amazon.com/ap/register, reached from imdb.com, and the login
// was saved only for amazon.com, so bu.signIn() on imdb.com found nothing.
test("a login made through a linked sign-in site is offered on both, and nowhere else", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linked-host-"));
  const store = memorySecretStore();
  const ask = (request) => handleCredentialRequest(request, dir, store);
  const saved = await ask({
    credential: "save",
    url: "https://www.amazon.com/ap/register?openid.return_to=https%3A%2F%2Fwww.imdb.com%2F",
    username: "agent@example.com",
    password: "fake-Passw0rd!",
    source: "agent",
    linkedFrom: "www.imdb.com",
  });
  assert.equal(saved.saved, true);
  for (const url of ["https://www.amazon.com/ap/signin", "https://www.imdb.com/ap/signin"]) {
    const answer = await ask({ credential: "login", url });
    assert.equal(answer.logins.length, 1, url);
    assert.equal(answer.logins[0].name, "amazon.com");
    assert.equal(answer.logins[0].password, "fake-Passw0rd!");
    const methods = await ask({ credential: "methods", url });
    assert.equal(methods.methods.length, 1, url);
  }
  for (const url of ["https://evil.example/login", "https://imdb.com.evil.example/"]) {
    const answer = await ask({ credential: "login", url });
    assert.equal(answer.logins.length, 0, url);
    assert.equal(answer.error, "NO_SAVED_LOGIN");
  }
  // Saving again without a link keeps the one already recorded.
  await ask({
    credential: "save",
    url: "https://www.amazon.com/ap/signin",
    username: "agent@example.com",
    password: "fake-Passw0rd-2!",
    source: "agent",
  });
  const again = await ask({ credential: "login", url: "https://www.imdb.com/" });
  assert.equal(again.logins[0]?.password, "fake-Passw0rd-2!");
});
