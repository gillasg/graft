import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Agent Accounts for browser end-to-end tests: a fake `secret-tool` (through
// GRAFT_KEYCHAIN_HELPER, so it runs on every OS) plus the vault's index in the test's home.
// Every password the engine saves is recorded as a write, and `lock()` makes saves refuse the
// way a locked keychain does while lookups still answer.

export async function fakeAgentVault(home) {
  const dir = await mkdtemp(join(tmpdir(), "fake-agent-vault-"));
  const statePath = join(dir, "state.json");
  const helper = join(dir, "secret-tool.mjs");
  const write = (state) => writeFile(statePath, JSON.stringify(state));
  await write({ locked: false, items: {}, writes: [] });
  await writeFile(
    helper,
    `import { readFileSync, writeFileSync } from "node:fs";
const path = ${JSON.stringify(statePath)};
const state = JSON.parse(readFileSync(path, "utf8"));
const [, action, ...rest] = process.argv.slice(2);
const service = rest.at(-3);
const account = rest.at(-1);
const key = service + "|" + account;
if (action === "store") {
  if (state.locked) {
    process.stderr.write("Cannot create an item in a locked collection\\n");
    process.exit(1);
  }
  const secret = readFileSync(0, "utf8");
  state.items[key] = secret;
  if (service === "graft-agent-vault") {
    const [, host, username] = account.split("|");
    const password = secret.startsWith("graft-b64:")
      ? Buffer.from(secret.slice("graft-b64:".length), "base64").toString("utf8")
      : secret;
    state.writes.push({ kind: "create", item: { login: { username, password, uris: [{ uri: "https://" + host }] } } });
  }
  writeFileSync(path, JSON.stringify(state));
} else if (action === "clear") {
  delete state.items[key];
  writeFileSync(path, JSON.stringify(state));
} else if (action === "lookup") {
  if (state.items[key] === undefined) process.exit(1);
  process.stdout.write(state.items[key]);
}
`,
  );
  const read = async () => JSON.parse(await readFile(statePath, "utf8"));
  /** Puts logins in the vault (as user-granted accounts) and clears every recorded write. */
  const reset = async (logins = []) => {
    const items = {};
    const entries = logins.map(({ username, password, host }) => {
      items[`graft-agent-vault|default|${host}|${username}`] = password;
      return {
        profile: "default",
        host,
        username,
        source: "granted",
        hasTotp: false,
        updatedAt: new Date().toISOString(),
      };
    });
    await writeFile(join(home, "agent-vault.json"), JSON.stringify({ version: 1, entries }));
    await write({ locked: false, items, writes: [] });
  };
  await reset();
  return {
    dir,
    env: { GRAFT_KEYCHAIN_HELPER: helper },
    read,
    reset,
    lock: () => read().then((state) => write({ ...state, locked: true })),
    unlock: () => read().then((state) => write({ ...state, locked: false })),
    login: (username, password, site) => ({
      username,
      password,
      host: new URL(site).hostname.replace(/^www\./, ""),
    }),
  };
}
