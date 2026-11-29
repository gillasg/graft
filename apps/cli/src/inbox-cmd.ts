import {
  AgentInbox,
  OsKeychain,
  TIER_LABELS,
  handleInboxRequest,
  isTier,
  presetFor,
  sendPreview,
  type InboxPreset,
  type InboxRecord,
} from "@browserkit/credentials";
import { bridgeDataDirectory } from "@browserkit/tools/site-to-api";
import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { oauthClient, oauthProvider, runOAuthFlow } from "./inbox-oauth-cmd.js";
import { confirmAtTerminal, readSecret } from "./secret-input.js";

// `graft inbox`: the Agent Inbox, the user's own mailbox reached over IMAP/SMTP from this machine.
// Setup (connect, tier, senders, disconnect) is the user's; the reading and writing commands are
// the same calls agents make, inside the inbox's permission tier. A send always asks the person
// at the terminal first, and with no terminal (another agent driving the command line) it is
// refused: sending is irreversible.

export const inboxUsage = `Usage: graft inbox status [--json]
       graft inbox connect <address> [--preset gmail|outlook|fastmail|icloud|custom]
                           [--imap host[:port]] [--smtp host[:port]] [--tier <tier>]
                           [--oauth [--provider google|microsoft] [--client-id <id>]
                            [--client-file <client_secret.json>] [--no-open]
                            [--redirect-url http://127.0.0.1:<port>/callback]]
       graft inbox tier <otp_verification|read_draft|full> [--inbox address]
       graft inbox senders [--allow a@b.com,b.com] [--block c.com] [--inbox address]
       graft inbox test|disconnect [address]
       graft inbox list|search <query>|read <id>|draft [--inbox address] [--json]
       graft inbox send --to a@b.com --subject <text> --body <text>

  The App Password is typed at a hidden prompt or piped on stdin and sealed in the OS keychain.
  --oauth signs in with Google or Microsoft instead (XOAUTH2): the browser returns to this
  machine, or on a remote machine paste the address it ended on (or the code). The client ID can
  also come from GRAFT_GOOGLE_OAUTH_CLIENT_ID / GRAFT_MICROSOFT_OAUTH_CLIENT_ID, its secret from
  GRAFT_GOOGLE_OAUTH_CLIENT_SECRET / GRAFT_MICROSOFT_OAUTH_CLIENT_SECRET. Tokens refresh on their
  own and stay in the OS keychain.
  Tiers: otp_verification (the default; only sign-in codes and verification links),
  read_draft (also list, search, read through the injection shield, and drafts),
  full (also send, which always asks you first).`;

const directory = () => bridgeDataDirectory();
const inbox = () => new AgentInbox(directory(), new OsKeychain({ directory: directory() }));

function describe(record: InboxRecord): string {
  const check = record.lastCheck
    ? record.lastCheck.ok
      ? "connected"
      : `not answering: ${record.lastCheck.detail ?? ""}`
    : "not tested";
  return `${record.address} · ${TIER_LABELS[record.tier]} · ${check}`;
}

function endpoint(value: string | undefined): { host: string; port?: number } | undefined {
  if (!value) return undefined;
  const [host = "", port] = value.split(":");
  return { host, ...(port ? { port: Number(port) } : {}) };
}

async function connect(args: Args): Promise<number> {
  const address = args.positional[1];
  if (!address) throw new Error("Usage: graft inbox connect <address> [--preset ...]");
  const preset = (flag(args, "preset") ?? presetFor(address)) as InboxPreset;
  const tier = flag(args, "tier");
  const imap = endpoint(flag(args, "imap"));
  const smtp = endpoint(flag(args, "smtp"));
  const base = {
    address,
    preset,
    ...(imap ? { imap } : {}),
    ...(smtp ? { smtp } : {}),
    ...(isTier(tier) ? { tier } : {}),
  };
  if (has(args, "oauth")) return connectOAuth(args, base);
  const password = await readSecret(`App Password for ${address}: `);
  const record = await inbox().connect({ ...base, password });
  process.stdout.write(
    `Connected: ${describe(record)}. The App Password is sealed in the OS keychain.\n`,
  );
  return 0;
}

async function connectOAuth(
  args: Args,
  base: { address: string; preset: InboxPreset },
): Promise<number> {
  const provider = oauthProvider(args, base.preset);
  const client = await oauthClient(args, provider);
  const tokens = await runOAuthFlow(args, base.address, provider, client);
  const record = await inbox().connectOAuth({
    ...base,
    provider,
    clientId: client.clientId,
    ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}),
    tokens,
  });
  process.stdout.write(
    `Connected with ${provider === "google" ? "Google" : "Microsoft"} sign-in: ${describe(record)}. The tokens are sealed in the OS keychain.\n`,
  );
  return 0;
}

async function status(args: Args): Promise<number> {
  const records = await inbox().list();
  if (has(args, "json"))
    process.stdout.write(
      JSON.stringify(await handleInboxRequest({ inbox: { action: "status" } }, directory())) + "\n",
    );
  else
    process.stdout.write(
      (records.length ? records.map(describe).join("\n") : "No Agent Inbox is connected.") + "\n",
    );
  return 0;
}

async function setTier(args: Args): Promise<number> {
  const tier = args.positional[1];
  if (!isTier(tier)) throw new Error("Usage: graft inbox tier <otp_verification|read_draft|full>");
  const address = flag(args, "inbox") ?? (await inbox().list())[0]?.address ?? "";
  const record = await inbox().configure(address, { tier });
  process.stdout.write(`${describe(record)}\n`);
  return 0;
}

async function senders(args: Args): Promise<number> {
  const split = (value: string | undefined) =>
    value === undefined ? undefined : value.split(",").filter(Boolean);
  const address = flag(args, "inbox") ?? (await inbox().list())[0]?.address ?? "";
  const allow = split(flag(args, "allow"));
  const block = split(flag(args, "block"));
  const record = await inbox().configure(address, {
    ...(allow ? { allow } : {}),
    ...(block ? { block } : {}),
  });
  process.stdout.write(
    `Allow: ${record.allow.join(", ") || "everyone"}\nBlock: ${record.block.join(", ") || "no one"}\n`,
  );
  return 0;
}

async function testOrDisconnect(args: Args): Promise<number> {
  const [action, given] = args.positional;
  const address = given ?? (await inbox().list())[0]?.address ?? "";
  if (action === "test") {
    const record = await inbox().test(address);
    process.stdout.write(`${describe(record)}\n`);
    return record.lastCheck?.ok ? 0 : 1;
  }
  const removed = await inbox().disconnect(address);
  process.stdout.write(
    removed
      ? `Disconnected ${address}; its App Password left the keychain.\n`
      : `No inbox ${address}.\n`,
  );
  return removed ? 0 : 1;
}

function mailFields(
  action: string,
  value: string | undefined,
  args: Args,
  message: { to: string[]; subject: string; body: string },
): Record<string, unknown> {
  const which = flag(args, "inbox");
  return {
    ...(which ? { inbox: which } : {}),
    ...(action === "search" && value ? { query: value } : {}),
    ...(action === "read" ? { id: value ?? "" } : {}),
    ...(action === "draft" || action === "send" ? message : {}),
  };
}

/** list, search, read, draft and send: the agent's own calls, inside the tier. */
async function mail(args: Args): Promise<number> {
  const [action = "list", value] = args.positional;
  const message = {
    to: (flag(args, "to") ?? "").split(",").filter(Boolean),
    subject: flag(args, "subject") ?? "",
    body: flag(args, "body") ?? "",
  };
  const fields = mailFields(action, value, args, message);
  if (action === "send") fields.confirmed = await confirmSend(message);
  const answer = await handleInboxRequest(
    { inbox: { ...fields, action } } as Parameters<typeof handleInboxRequest>[0],
    directory(),
  );
  process.stdout.write(JSON.stringify(answer, null, has(args, "json") ? 0 : 2) + "\n");
  return 0;
}

async function confirmSend(message: {
  to: string[];
  subject: string;
  body: string;
}): Promise<boolean> {
  const preview = sendPreview(message);
  process.stderr.write(
    `To: ${preview.to.join(", ")}\nSubject: ${preview.subject}\n\n${preview.preview}\n\n`,
  );
  const yes = await confirmAtTerminal("Sending email is irreversible. Send it? [y/N] ");
  if (!yes)
    throw new Error(
      "CONFIRMATION_REQUIRED: the send was not approved at a terminal, so nothing was sent",
    );
  return true;
}

export async function inboxCommand(args: Args): Promise<number> {
  const action = args.positional[0] ?? "status";
  const actions: Record<string, (args: Args) => Promise<number>> = {
    status,
    connect,
    tier: setTier,
    senders,
    test: testOrDisconnect,
    disconnect: testOrDisconnect,
    list: mail,
    search: mail,
    read: mail,
    draft: mail,
    send: mail,
  };
  const run = actions[action];
  if (!run) {
    process.stdout.write(inboxUsage + "\n");
    return 1;
  }
  return run(args);
}

export const inboxCommandSpec: Command = {
  name: "inbox",
  group: "Sign in",
  summary: "the Agent Inbox: sign-in codes, then read, draft and send as you allow",
  help: inboxUsage,
  run: inboxCommand,
};
