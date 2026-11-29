import {
  AUTH_METHODS,
  AgentVault,
  OsKeychain,
  isAuthMethod,
  type VaultEntry,
} from "@browserkit/credentials";
import { bridgeDataDirectory } from "@browserkit/tools/site-to-api";
import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { readSecret } from "./secret-input.js";

// `graft signin`: Agent Accounts Graft signs in with. It holds only the accounts the
// agent made (sign-ups) and the ones the user granted it, in the OS keychain, keyed by Chrome
// profile, exact host and username. A personal password manager is never connected. The agent
// calls bu.signIn() on a sign-in page; the password goes from the keychain into the page.

export const signinUsage = `Usage: graft signin status [--json]
       graft signin list [--browser name] [--json]
       graft signin grant <host> <username> [--browser name] [--totp]
       graft signin remove <host> <username> [--browser name]
       graft signin method <host> <username> <password|email-otp|magic-link|google|phone-only> [--browser name]

  status   whether the OS keychain answers (macOS Keychain, Windows DPAPI, Linux Secret Service)
  list     the accounts Graft may use: site, username, Agent-created or User-granted
  grant    give Graft one of your accounts: the password (and with --totp the two-factor setup
           key) is typed at a hidden prompt or piped on stdin, and sealed in the keychain
  remove   revoke an account: its password and two-factor key leave the keychain
  method   how the site signs this account in, so bu.signIn() takes that path at once:
           password, email-otp (a code mailed to the Agent Inbox), magic-link (a mailed link),
           google (Continue with Google, no password) or phone-only (handed to you)

The accounts and signin commands are the same.

--browser <name> (a name from graft browsers) keeps the account to that Chrome profile.`;

const keychain = () => new OsKeychain({ directory: bridgeDataDirectory() });
const vault = () => new AgentVault(bridgeDataDirectory(), keychain());

const METHOD_LABELS: Record<string, string> = {
  password: "Password",
  "email-otp": "Email code",
  "magic-link": "Email link",
  google: "Google",
  "phone-only": "Phone only",
};

export function describeEntry(entry: VaultEntry): string {
  const source = entry.source === "agent" ? "Agent-created" : "User-granted";
  const totp = entry.hasTotp ? " · 2FA" : "";
  const method = METHOD_LABELS[entry.authMethod] ?? "Password";
  return `${entry.host} · ${entry.username} · ${method} · ${source}${totp}${entry.profile === "default" ? "" : ` (${entry.profile})`}`;
}

async function status(args: Args): Promise<number> {
  const state = await keychain().status();
  const count = (await vault().list()).length;
  if (has(args, "json")) process.stdout.write(JSON.stringify({ ...state, accounts: count }) + "\n");
  else if (state.available)
    process.stdout.write(
      `Agent Accounts: ${state.backend}, ${count} account${count === 1 ? "" : "s"}\n`,
    );
  else
    process.stdout.write(
      `Agent Accounts: KEYCHAIN_UNAVAILABLE (${state.detail ?? state.backend}). Graft hands sign-ins to you instead.\n`,
    );
  return state.available ? 0 : 1;
}

async function list(args: Args): Promise<number> {
  const browser = flag(args, "browser");
  const entries = await vault().list(browser);
  if (has(args, "json")) process.stdout.write(JSON.stringify(entries, null, 2) + "\n");
  else if (!entries.length)
    process.stdout.write(
      "No accounts yet. Sign-ups Graft makes, and accounts you grant, show here.\n",
    );
  else process.stdout.write(entries.map(describeEntry).join("\n") + "\n");
  return 0;
}

async function grant(args: Args): Promise<number> {
  const [, host, username] = args.positional;
  if (!host || !username)
    throw new Error("Usage: graft signin grant <host> <username> [--browser name] [--totp]");
  const password = await readSecret(`Password for ${username} on ${host}: `);
  const totp = has(args, "totp")
    ? await readSecret("Two-factor setup key or otpauth:// link: ")
    : "";
  const browser = flag(args, "browser");
  const entry = await vault().grant({
    host,
    username,
    password,
    ...(totp ? { totp } : {}),
    ...(browser ? { profile: browser } : {}),
  });
  process.stdout.write(`Granted: ${describeEntry(entry)}. Sealed in the OS keychain.\n`);
  return 0;
}

async function remove(args: Args): Promise<number> {
  const [, host, username] = args.positional;
  if (!host || !username)
    throw new Error("Usage: graft signin remove <host> <username> [--browser name]");
  const browser = flag(args, "browser");
  const removed = await vault().remove({
    host,
    username,
    ...(browser ? { profile: browser } : {}),
  });
  process.stdout.write(
    removed ? `Removed ${username} on ${host}.\n` : `No account ${username} on ${host}.\n`,
  );
  return removed ? 0 : 1;
}

async function method(args: Args): Promise<number> {
  const [, host, username, authMethod] = args.positional;
  if (!host || !username || !isAuthMethod(authMethod))
    throw new Error(
      `Usage: graft signin method <host> <username> <${AUTH_METHODS.join("|")}> [--browser name]`,
    );
  const browser = flag(args, "browser");
  const entry = await vault().setMethod({
    host,
    username,
    authMethod,
    source: "granted",
    ...(browser ? { profile: browser } : {}),
  });
  if (has(args, "json")) process.stdout.write(JSON.stringify(entry, null, 2) + "\n");
  else process.stdout.write(`Saved: ${describeEntry(entry)}.\n`);
  return 0;
}

export async function signinCommand(args: Args): Promise<number> {
  const action = args.positional[0] ?? "status";
  const actions: Record<string, (args: Args) => Promise<number>> = {
    status,
    list,
    grant,
    remove,
    method,
  };
  const run = actions[action];
  if (!run) {
    process.stdout.write(signinUsage + "\n");
    return 1;
  }
  return run(args);
}

export const signinCommandSpec: Command = {
  name: "signin",
  group: "Sign in",
  summary: "Agent Accounts Graft signs in with (OS keychain)",
  help: signinUsage,
  run: signinCommand,
};

/** `graft accounts`: the same Agent Accounts, under the name the side panel uses. */
export const accountsCommandSpec: Command = {
  ...signinCommandSpec,
  name: "accounts",
  summary: "Agent Accounts and how each site signs in (same as graft signin)",
  help: signinUsage.replaceAll("graft signin", "graft accounts"),
};
