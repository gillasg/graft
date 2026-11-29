import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AgentVault,
  KEYCHAIN_UNAVAILABLE,
  OsKeychain,
  handleCredentialRequest,
  isCredentialRequest,
  linuxDecode,
  linuxEncode,
  linuxGet,
  linuxSet,
  macGet,
  macSet,
  memorySecretStore,
  parseMacSecret,
  quoteSecurity,
  saysUnavailable,
  totpCode,
  hotp,
  base32Decode,
  isTotpSecret,
  windowsProtect,
  windowsUnprotect,
} from "../dist/index.js";

const home = () => mkdtemp(join(tmpdir(), "agent-vault-"));
const item = { service: "graft-agent-vault", account: "default|github.com|me" };

test("macOS writes go through security -i on stdin, never the command line", () => {
  const call = macSet(item, 'p"a\\ss word\nünïcødé');
  assert.equal(call.command, "security");
  assert.deepEqual(call.args, ["-i"]);
  assert.ok(!call.args.join(" ").includes('p"a'));
  const encoded = linuxEncode('p"a\\ss word\nünïcødé');
  assert.equal(
    call.input,
    `"add-generic-password" "-U" "-s" "graft-agent-vault" "-a" "default|github.com|me" "-w" "${encoded}"\n`,
  );
  assert.equal(parseMacSecret(encoded + "\n"), 'p"a\\ss word\nünïcødé');
  assert.equal(parseMacSecret("saved-before-the-marker\n"), "saved-before-the-marker");
  assert.equal(quoteSecurity('a"b'), '"a\\"b"');
  assert.deepEqual(macGet(item).args, [
    "find-generic-password",
    "-s",
    "graft-agent-vault",
    "-a",
    "default|github.com|me",
    "-w",
  ]);
});

test("Linux secret-tool gets the secret on stdin and attributes as arguments", () => {
  const call = linuxSet(item, "hunter2", "Graft");
  assert.equal(call.command, "secret-tool");
  assert.deepEqual(call.args, [
    "store",
    "--label=Graft",
    "service",
    "graft-agent-vault",
    "account",
    "default|github.com|me",
  ]);
  // Base64 behind a marker: secret-tool rewrites backslash escapes it reads from a pipe.
  assert.equal(call.input, linuxEncode("hunter2"));
  assert.equal(linuxDecode(call.input), "hunter2");
  assert.equal(linuxDecode(linuxEncode("a\\s\\nb")), "a\\s\\nb");
  assert.equal(linuxDecode("saved-before-the-marker"), "saved-before-the-marker");
  assert.deepEqual(linuxGet(item).args.slice(0, 1), ["lookup"]);
});

test("Windows uses DPAPI CurrentUser through PowerShell with the secret on stdin", () => {
  const call = windowsProtect("s3cret", "graft-agent-vault\nme's");
  assert.equal(call.command, "powershell.exe");
  assert.ok(call.args.includes("-NonInteractive"));
  const script = call.args.at(-1);
  assert.match(script, /ProtectedData\]::Protect/);
  assert.match(script, /DataProtectionScope\]::CurrentUser/);
  assert.match(script, /me''s/);
  assert.ok(!script.includes("s3cret"));
  assert.equal(call.input, "s3cret");
  assert.match(windowsUnprotect("QUJD", "x").args.at(-1), /Unprotect/);
});

/** A fake of the OS tools: an in-memory keychain behind the exact calls Graft makes. */
function fakeTools(platform, { unavailable = false } = {}) {
  const items = new Map();
  const calls = [];
  const run = async (command, args, input) => {
    calls.push({ command, args, input });
    if (unavailable)
      return { code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus without X11 $DISPLAY" };
    if (command === "secret-tool") return secretTool(items, args, input);
    if (command === "security") return security(items, args, input);
    if (command === "powershell.exe") return powershell(args, input);
    return { code: 1, stdout: "", stderr: "", missing: true };
  };
  return {
    run,
    calls,
    items,
    keychain: (directory) => new OsKeychain({ platform, run, directory }),
  };
}

function secretTool(items, args, input) {
  const key = `${args.at(-3)}|${args.at(-1)}`;
  if (args[0] === "store") items.set(key, input);
  if (args[0] === "clear") items.delete(key);
  if (args[0] === "lookup") {
    const value = items.get(key);
    return value === undefined
      ? { code: 1, stdout: "", stderr: "" }
      : { code: 0, stdout: value, stderr: "" };
  }
  return { code: 0, stdout: "", stderr: "" };
}

function security(items, args, input) {
  if (args[0] === "-i") {
    const words = [...input.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
      m[1].replace(/\\(.)/g, "$1"),
    );
    items.set(`${words[3]}|${words[5]}`, words[7]);
    return { code: 0, stdout: "", stderr: "" };
  }
  if (args[0] === "default-keychain") return { code: 0, stdout: "login.keychain", stderr: "" };
  const key = `${args[2]}|${args[4]}`;
  if (args[0] === "delete-generic-password") items.delete(key);
  if (args[0] === "find-generic-password") {
    const value = items.get(key);
    return value === undefined
      ? { code: 44, stdout: "", stderr: "The specified item could not be found in the keychain." }
      : { code: 0, stdout: value + "\n", stderr: "" };
  }
  return { code: 0, stdout: "", stderr: "" };
}

/** Stands in for DPAPI with a reversible encoding, so the round trip and file layout are real. */
function powershell(args, input) {
  const script = args.at(-1);
  if (/::Protect\(/.test(script))
    return { code: 0, stdout: Buffer.from("dpapi:" + input).toString("base64"), stderr: "" };
  if (/::Unprotect\(/.test(script))
    return {
      code: 0,
      stdout: Buffer.from(input, "base64")
        .toString()
        .replace(/^dpapi:/, ""),
      stderr: "",
    };
  return { code: 0, stdout: "ok", stderr: "" };
}

for (const platform of ["linux", "darwin", "win32"]) {
  test(`${platform}: set, get and delete round-trip through the OS tool`, async () => {
    const directory = await home();
    const tools = fakeTools(platform);
    const keychain = tools.keychain(directory);
    assert.equal((await keychain.status()).available, true);
    await keychain.set(item, 'pa ss"word');
    assert.equal(await keychain.get(item), 'pa ss"word');
    await keychain.delete(item);
    assert.equal(await keychain.get(item), undefined);
    // No call ever carried the password on its command line.
    assert.ok(tools.calls.every((call) => !call.args.join(" ").includes("pa ss")));
  });
}

test("Windows keeps only DPAPI ciphertext on disk", async () => {
  const directory = await home();
  const keychain = fakeTools("win32").keychain(directory);
  await keychain.set(item, "plain-secret");
  const files = await readdir(join(directory, "agent-keychain"));
  assert.equal(files.length, 1);
  const stored = await readFile(join(directory, "agent-keychain", files[0]), "utf8");
  assert.ok(!stored.includes("plain-secret"));
});

test("no Secret Service: KEYCHAIN_UNAVAILABLE, nothing written, sign-in falls back", async () => {
  const directory = await home();
  const keychain = fakeTools("linux", { unavailable: true }).keychain(directory);
  const status = await keychain.status();
  assert.equal(status.available, false);
  assert.ok(saysUnavailable("Cannot autolaunch D-Bus without X11"));
  await assert.rejects(keychain.set(item, "x"), (error) => error.code === KEYCHAIN_UNAVAILABLE);
  const vault = new AgentVault(directory, keychain);
  await assert.rejects(vault.grant({ host: "github.com", username: "me", password: "x" }));
  assert.deepEqual(await readdir(directory), []);
  const answer = await handleCredentialRequest(
    { credential: "login", url: "https://github.com/login" },
    directory,
    keychain,
  );
  assert.equal(answer.error, "KEYCHAIN_UNAVAILABLE");
  assert.deepEqual(answer.logins, []);
  const save = await handleCredentialRequest(
    {
      credential: "save",
      url: "https://github.com",
      username: "me",
      password: "x",
      source: "agent",
    },
    directory,
    keychain,
  );
  assert.deepEqual(save, { saved: false, provider: null, error: "KEYCHAIN_UNAVAILABLE" });
});

test("a missing secret-tool is unavailable, never a crash", async () => {
  const run = async () => ({ code: 1, stdout: "", stderr: "", missing: true });
  const keychain = new OsKeychain({ platform: "linux", run, directory: await home() });
  assert.equal((await keychain.status()).available, false);
  await assert.rejects(keychain.get(item), (error) => error.code === KEYCHAIN_UNAVAILABLE);
});

test("RFC 6238 test vectors (SHA-1)", () => {
  // The RFC's key is the ASCII "12345678901234567890", base32 below.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
  const vectors = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];
  for (const [seconds, code] of vectors) assert.equal(totpCode(secret, seconds * 1000, 8), code);
  assert.equal(totpCode(secret, 59_000), "287082");
  assert.equal(hotp(Buffer.from("12345678901234567890"), 0), "755224");
  assert.equal(
    totpCode(`otpauth://totp/GitHub:me?secret=${secret}&issuer=GitHub`, 59_000),
    "287082",
  );
  assert.ok(isTotpSecret(secret));
  assert.ok(!isTotpSecret("not a secret!"));
});

test("profiles never share logins and a login is only offered on its exact host", async () => {
  const directory = await home();
  const store = memorySecretStore();
  const vault = new AgentVault(directory, store);
  await vault.grant({
    profile: "work",
    host: "https://github.com/login",
    username: "w@x.com",
    password: "work-pass",
  });
  await vault.saveAgentLogin({
    url: "https://github.com/signup",
    username: "bot",
    password: "agent-pass",
  });
  assert.deepEqual(
    (await vault.logins("work", "https://github.com/login")).map((l) => l.username),
    ["w@x.com"],
  );
  assert.deepEqual(
    (await vault.logins(undefined, "https://github.com")).map((l) => l.username),
    ["bot"],
  );
  assert.equal((await vault.logins("eval", "https://github.com")).length, 0);
  // Look-alikes and subdomains get nothing.
  assert.equal((await vault.logins("work", "https://github.com.evil.io")).length, 0);
  assert.equal((await vault.logins("work", "https://gist.github.com")).length, 0);
  const listed = await vault.list();
  assert.deepEqual(listed.map((entry) => [entry.profile, entry.host, entry.source]).sort(), [
    ["default", "github.com", "agent"],
    ["work", "github.com", "granted"],
  ]);
  // The index on disk names accounts and holds no secret.
  const index = await readFile(join(directory, "agent-vault.json"), "utf8");
  assert.ok(!index.includes("work-pass") && !index.includes("agent-pass"));
  assert.equal(
    await vault.remove({ profile: "work", host: "github.com", username: "w@x.com" }),
    true,
  );
  assert.equal((await vault.logins("work", "https://github.com")).length, 0);
  assert.equal(store.size(), 1);
});

test("TOTP codes come only for the entry's own host and profile", async () => {
  const directory = await home();
  const store = memorySecretStore();
  const vault = new AgentVault(directory, store);
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  await vault.grant({ host: "github.com", username: "me", password: "p", totp: secret });
  const [login] = await vault.logins(undefined, "https://github.com");
  assert.equal(login.hasTotp, true);
  assert.equal(await vault.totp(undefined, "https://github.com", login.id, 59_000), "287082");
  assert.equal(await vault.totp(undefined, "https://evil.io", login.id, 59_000), undefined);
  assert.equal(await vault.totp("work", "https://github.com", login.id, 59_000), undefined);
  await assert.rejects(
    vault.grant({ host: "github.com", username: "me", password: "p", totp: "nope" }),
  );
});

test("the engine's requests: login, totp, save (agent only) and manager", async () => {
  const directory = await home();
  const store = memorySecretStore();
  assert.ok(isCredentialRequest({ credential: "inbox-code", url: "https://a.com" }));
  assert.ok(!isCredentialRequest({ credential: "dump", url: "https://a.com" }));
  assert.ok(!isCredentialRequest({ credential: "login" }));
  const empty = await handleCredentialRequest(
    { credential: "login", url: "https://x.com" },
    directory,
    store,
  );
  assert.equal(empty.error, "NO_SAVED_LOGIN");
  const saved = await handleCredentialRequest(
    {
      credential: "save",
      url: "https://x.com/join",
      username: "bot",
      password: "gen",
      source: "agent",
    },
    directory,
    store,
    "eval",
  );
  assert.deepEqual(saved, { saved: true, provider: "Agent Accounts" });
  // A password a person typed is never taken into the agent's store.
  const theirs = await handleCredentialRequest(
    { credential: "save", url: "https://x.com", username: "me", password: "mine", source: "user" },
    directory,
    store,
  );
  assert.deepEqual(theirs, { saved: false, provider: null });
  const login = await handleCredentialRequest(
    { credential: "login", url: "https://x.com" },
    directory,
    store,
    "eval",
  );
  assert.equal(login.logins[0].password, "gen");
  const other = await handleCredentialRequest(
    { credential: "login", url: "https://x.com" },
    directory,
    store,
  );
  assert.equal(other.logins.length, 0);
  assert.deepEqual(
    await handleCredentialRequest(
      { credential: "manager", url: "https://x.com" },
      directory,
      store,
    ),
    { provider: "Agent Accounts" },
  );
  assert.deepEqual(
    await handleCredentialRequest(
      { credential: "inbox-code", url: "https://x.com" },
      directory,
      store,
    ),
    { code: null },
  );
  await assert.rejects(
    handleCredentialRequest({ credential: "login", url: "file:///etc" }, directory, store),
  );
});
