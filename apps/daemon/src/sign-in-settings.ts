import {
  AgentInbox,
  AgentVault,
  OsKeychain,
  type InboxRecord,
  type SecretStore,
} from "@browserkit/credentials";
import type { SignInSettingsPayload, SignInSettingsResult } from "@graft/protocol";
import { browserkitHome } from "@browserkit/tools/host";
import { forgetPasswordManagerStatus } from "./password-manager-status.js";

// Manage → Sign-in. The user grants and revokes the accounts Graft may sign in with, and connects
// the Agent Inbox. Passwords, App Passwords and TOTP secrets arrive here once and go straight into
// the OS keychain; the answer names accounts and inboxes and never carries a secret back.

export async function applySignInSettings(
  change: SignInSettingsPayload,
  options: { directory?: string; store?: SecretStore } = {},
): Promise<SignInSettingsResult> {
  const directory = options.directory ?? browserkitHome();
  const store = options.store ?? new OsKeychain({ directory });
  let error: string | undefined;
  try {
    await applyChange(change, new AgentVault(directory, store), new AgentInbox(directory, store));
  } catch (failure) {
    error = describe(failure);
  }
  if (change.action !== "read") forgetPasswordManagerStatus();
  return snapshot(directory, store, error);
}

async function applyChange(
  change: SignInSettingsPayload,
  vault: AgentVault,
  inbox: AgentInbox,
): Promise<void> {
  const handlers: Record<SignInSettingsPayload["action"], () => Promise<unknown>> = {
    read: async () => undefined,
    grant: () =>
      vault.grant({
        ...(change.profile ? { profile: change.profile } : {}),
        host: change.host ?? "",
        username: change.username ?? "",
        password: change.password ?? "",
        ...(change.totp?.trim() ? { totp: change.totp } : {}),
      }),
    remove: () =>
      vault.remove({
        ...(change.profile ? { profile: change.profile } : {}),
        host: change.host ?? "",
        username: change.username ?? "",
      }),
    inbox_connect: () => inbox.connect(connectInput(change)),
    inbox_test: () => inbox.test(change.address),
    inbox_configure: () =>
      inbox.configure(change.address ?? "", {
        ...(change.tier ? { tier: change.tier } : {}),
        ...(change.allow ? { allow: change.allow } : {}),
        ...(change.block ? { block: change.block } : {}),
      }),
    inbox_disconnect: () => inbox.disconnect(change.address ?? ""),
  };
  await handlers[change.action]();
}

function serverEndpoint(
  host: string | undefined,
  port: number | undefined,
): { host: string; port?: number } | undefined {
  if (!host) return undefined;
  return port ? { host, port } : { host };
}

function connectInput(change: SignInSettingsPayload): Parameters<AgentInbox["connect"]>[0] {
  const imap = serverEndpoint(change.imapHost, change.imapPort);
  const smtp = serverEndpoint(change.smtpHost, change.smtpPort);
  return {
    address: change.address ?? "",
    password: change.password ?? "",
    preset: change.preset ?? "custom",
    ...(change.username?.trim() ? { username: change.username } : {}),
    ...(imap ? { imap } : {}),
    ...(smtp ? { smtp } : {}),
    ...(change.tier ? { tier: change.tier } : {}),
    ...(change.allow ? { allow: change.allow } : {}),
    ...(change.block ? { block: change.block } : {}),
  };
}

async function snapshot(
  directory: string,
  store: SecretStore,
  error: string | undefined,
): Promise<SignInSettingsResult> {
  const status = await store.status().catch(() => ({ available: false, backend: "None" }));
  const accounts = await new AgentVault(directory, store).list();
  const inboxes = await new AgentInbox(directory, store).list();
  return {
    kind: "settings.sign-in",
    keychain: {
      available: status.available,
      backend: status.backend.slice(0, 80),
      ...("detail" in status && status.detail
        ? { detail: String(status.detail).slice(0, 300) }
        : {}),
    },
    accounts: accounts.slice(0, 500).map((entry) => ({
      profile: entry.profile,
      host: entry.host,
      username: entry.username,
      source: entry.source,
      hasTotp: entry.hasTotp,
      updatedAt: entry.updatedAt,
    })),
    inboxes: inboxes.slice(0, 20).map(inboxDto),
    ...(error ? { error } : {}),
  };
}

function inboxDto(record: InboxRecord): SignInSettingsResult["inboxes"][number] {
  return {
    address: record.address,
    preset: record.preset,
    tier: record.tier,
    allow: record.allow,
    block: record.block,
    imapHost: record.imap.host,
    smtpHost: record.smtp.host,
    ...(record.lastCheck
      ? {
          lastCheck: {
            ok: record.lastCheck.ok,
            at: record.lastCheck.at,
            ...(record.lastCheck.detail ? { detail: record.lastCheck.detail.slice(0, 300) } : {}),
          },
        }
      : {}),
  };
}

/** Plain words for the page; an error never quotes what was typed. */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const known: [RegExp, string][] = [
    [
      /KEYCHAIN_UNAVAILABLE/,
      "The system keychain is not available on this computer, so nothing was saved.",
    ],
    [/INVALID_HOST/, "Enter the site's address, like github.com."],
    [/INVALID_LOGIN/, "Enter both the username and the password."],
    [
      /INVALID_TOTP_SECRET/,
      "That two-factor key was not recognised. Paste the setup key or the otpauth:// link.",
    ],
    [/INVALID_ADDRESS/, "Enter the full email address."],
    [/LOGIN_FAILED/, "The mail server refused that address and App Password."],
    [/INVALID_MAIL_SERVER/, "Check the mail server's name and port."],
    [/NO_INBOX/, "That inbox is not connected."],
  ];
  return (
    known.find(([pattern]) => pattern.test(message))?.[1] ??
    "That did not work. Check the details and try again."
  ).slice(0, 300);
}
