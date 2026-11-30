import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChallengeMethodMemory } from "../dist/index.js";

const home = () => mkdtemp(join(tmpdir(), "challenge-methods-"));

test("a chosen method is remembered per site so it is not asked again", async () => {
  const dir = await home();
  const memory = new ChallengeMethodMemory(dir);
  assert.equal(await memory.preferred("https://bank.example/login"), undefined);
  await memory.remember("https://www.bank.example/verify", "authenticator");
  assert.equal(await memory.preferred("bank.example", ["sms", "authenticator"]), "authenticator");
  assert.equal(await new ChallengeMethodMemory(dir).preferred("bank.example"), "authenticator");
});

test("a remembered method the site no longer offers is not used", async () => {
  const memory = new ChallengeMethodMemory(await home());
  await memory.remember("bank.example", "sms");
  assert.equal(await memory.preferred("bank.example", ["email", "passkey"]), undefined);
});

test("choices are kept apart by browser profile and replaced, not stacked", async () => {
  const dir = await home();
  const memory = new ChallengeMethodMemory(dir);
  await memory.remember("bank.example", "sms", "work");
  await memory.remember("bank.example", "email", "work");
  await memory.remember("bank.example", "passkey");
  assert.equal(await memory.preferred("bank.example", undefined, "work"), "email");
  assert.equal(await memory.preferred("bank.example"), "passkey");
  const file = JSON.parse(await readFile(join(dir, "challenge-methods.json"), "utf8"));
  assert.equal(file.choices.length, 2);
  assert.equal((await stat(join(dir, "challenge-methods.json"))).mode & 0o777, 0o600);
});

test("forget clears a choice and unknown methods are refused", async () => {
  const memory = new ChallengeMethodMemory(await home());
  await memory.remember("bank.example", "sms");
  assert.equal(await memory.forget("bank.example"), true);
  assert.equal(await memory.forget("bank.example"), false);
  await assert.rejects(memory.remember("bank.example", "carrier-pigeon"), /Unknown/);
});
