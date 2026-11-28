import { AgentVault, OsKeychain } from "@browserkit/credentials";
import { has, type Args } from "../args.js";
import { out } from "../output.js";
import { dataDirectory } from "../paths.js";
import type { Command } from "../usage.js";

// `browserkit signin status|list|remove`: Agent Accounts agents sign in with. It
// holds only the accounts the agent made and the ones the user granted it, in the OS keychain;
// a personal password manager is never connected. bu.signIn() then fills a sign-in form from it,
// and the agent never sees the password.

async function status(args: Args): Promise<number> {
  const keychain = new OsKeychain({ directory: dataDirectory() });
  const state = await keychain.status();
  const count = (await new AgentVault(dataDirectory(), keychain).list()).length;
  if (has(args, "json")) out(JSON.stringify({ ...state, accounts: count }));
  else
    out(
      state.available
        ? `Agent Accounts: ${state.backend}, ${count} account${count === 1 ? "" : "s"}`
        : `Agent Accounts: KEYCHAIN_UNAVAILABLE (${state.detail ?? state.backend}). Sign-ins are handed to you.`,
    );
  return state.available ? 0 : 1;
}

async function list(args: Args): Promise<number> {
  const vault = new AgentVault(dataDirectory(), new OsKeychain({ directory: dataDirectory() }));
  const entries = await vault.list();
  if (has(args, "json")) out(JSON.stringify(entries));
  else if (!entries.length)
    out("No accounts yet. Sign-ups the agent makes, and accounts you grant, show here.");
  else
    for (const entry of entries)
      out(
        `${entry.host}  ${entry.username}  ${entry.source === "agent" ? "Agent-created" : "User-granted"}  (${entry.profile})`,
      );
  return 0;
}

async function remove(args: Args): Promise<number> {
  const [, host, username] = args.positional;
  if (!host || !username)
    throw new Error("Usage: browserkit signin remove <host> <username> [--browser name]");
  const browser = typeof args.flags.browser === "string" ? args.flags.browser : undefined;
  const vault = new AgentVault(dataDirectory(), new OsKeychain({ directory: dataDirectory() }));
  const removed = await vault.remove({ host, username, ...(browser ? { profile: browser } : {}) });
  out(removed ? `Removed ${username} on ${host}.` : `No account ${username} on ${host}.`);
  return removed ? 0 : 1;
}

async function signin(args: Args): Promise<number> {
  const [action = "status"] = args.positional;
  if (action === "status") return status(args);
  if (action === "list") return list(args);
  if (action === "remove") return remove(args);
  throw new Error(`Unknown signin action "${action}": status, list or remove`);
}

export const signinCommand: Command = {
  name: "signin",
  group: "Sign in",
  summary: "Agent Accounts agents sign in with (OS keychain)",
  help: `Usage: browserkit signin status [--json]
       browserkit signin list [--json]
       browserkit signin remove <host> <username> [--browser name]

  status   whether the OS keychain answers, and how many accounts the agent may use
  list     the accounts: site, username, Agent-created or User-granted, Chrome profile
  remove   revoke one account (its password and TOTP secret leave the keychain)

Agent Accounts holds only accounts the agent made and accounts you granted it, in
the OS keychain (macOS Keychain, Windows DPAPI, Linux Secret Service). Your own password manager
is never connected. bu.signIn() fills a site's sign-in form from it; the agent never sees the
password or the one-time code. Grant accounts in Graft's Manage → Sign-in.`,
  run: signin,
};
