import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostOf } from "./match.js";
import { isTotpSecret, totpCode, totpSecretOf } from "./totp.js";
import type { SecretStore } from "./keychain/index.js";

// Agent Accounts: the accounts Graft itself may sign in with, and nothing else.
// An entry is either one the agent made (a sign-up it did) or one the user granted it by hand.
// It is never the user's personal password manager. Each entry is keyed by the Chrome profile,
// the exact host and the username, so two profiles never share a login and a login is only ever
// offered on the very host it was saved for. Passwords and TOTP secrets live only in the OS
// keychain; the index on disk names the accounts and holds no secret.

export type VaultSource = "agent" | "granted";

/**
 * How a site signs this account in, so bu.signIn() takes the right path at once: a password form,
 * a code or a link mailed to the Agent Inbox, Google's "Continue with Google", or a phone the agent
 * cannot reach (handed to the user). Entries saved before this field existed are "password".
 */
export type AuthMethod = "password" | "email-otp" | "magic-link" | "google" | "phone-only";
export const AUTH_METHODS: readonly AuthMethod[] = [
  "password",
  "email-otp",
  "magic-link",
  "google",
  "phone-only",
];

export function isAuthMethod(value: unknown): value is AuthMethod {
  return AUTH_METHODS.includes(value as AuthMethod);
}

/** Methods that sign in with no password in the keychain. */
export function passwordless(method: AuthMethod): boolean {
  return method !== "password";
}

export interface VaultEntry {
  profile: string;
  host: string;
  username: string;
  source: VaultSource;
  hasTotp: boolean;
  /** How the site signs this account in ("password" when an old entry has none). */
  authMethod: AuthMethod;
  /**
   * Sites that sign in through this one (IMDb through Amazon): the sign-up was reached from that
   * site in the same tab and the page named it as where to go back. Offered there too.
   */
  linkedHosts?: string[];
  updatedAt: string;
}

export interface VaultLogin {
  /** Identifies the entry for a later TOTP request: never a secret. */
  id: string;
  name: string;
  username: string;
  password: string;
  hasTotp: boolean;
  authMethod: AuthMethod;
}

/** A site's saved sign-in method with no secret: what bu.signIn() reads before anything else. */
export interface VaultMethod {
  id: string;
  username: string;
  authMethod: AuthMethod;
}

export const VAULT_SERVICE = "graft-agent-vault";
export const TOTP_SERVICE = "graft-agent-vault-totp";
const INDEX = "agent-vault.json";

export function profileKey(browser?: string): string {
  const name = browser?.trim();
  return name ? name.slice(0, 80) : "default";
}

/** The exact host a login is saved for and offered on (lower case, without www.). */
export function exactHost(value: string): string | undefined {
  return hostOf(value);
}

function account(profile: string, host: string, username: string): string {
  return `${profile}|${host}|${username}`;
}

/** Whether a login saved for an entry is offered on this host: its own, or a site linked to it. */
export function offeredOn(entry: Pick<VaultEntry, "host" | "linkedHosts">, host: string): boolean {
  return entry.host === host || (entry.linkedHosts ?? []).includes(host);
}

function same(entry: VaultEntry, profile: string, host: string, username: string): boolean {
  return (
    entry.profile === profile &&
    entry.host === host &&
    entry.username.toLowerCase() === username.toLowerCase()
  );
}

export interface GrantInput {
  profile?: string;
  host: string;
  username: string;
  password: string;
  totp?: string;
}

export interface MethodInput {
  profile?: string;
  /** The site's address or host. */
  host: string;
  /** The account's email or username (for Google, the Google account's email). */
  username: string;
  authMethod: AuthMethod;
  source?: VaultSource;
}

export class AgentVault {
  constructor(
    private readonly directory: string,
    private readonly store: SecretStore,
  ) {}

  async list(profile?: string): Promise<VaultEntry[]> {
    const entries = await this.#read();
    return profile === undefined ? entries : entries.filter((entry) => entry.profile === profile);
  }

  /** The user grants Graft one of their accounts: sealed straight into the OS keychain. */
  async grant(input: GrantInput): Promise<VaultEntry> {
    const host = exactHost(input.host);
    const username = input.username.trim();
    if (!host) throw new Error("INVALID_HOST: give the site's address, like github.com");
    if (!username || !input.password) throw new Error("INVALID_LOGIN: username and password");
    if (input.totp && !isTotpSecret(input.totp))
      throw new Error("INVALID_TOTP_SECRET: paste the setup key or the otpauth:// link");
    const profile = profileKey(input.profile);
    await this.store.set(
      { service: VAULT_SERVICE, account: account(profile, host, username) },
      input.password,
    );
    if (input.totp)
      await this.store.set(
        { service: TOTP_SERVICE, account: account(profile, host, username) },
        totpSecretOf(input.totp),
      );
    return this.#upsert({
      profile,
      host,
      username,
      source: "granted",
      hasTotp: Boolean(input.totp),
      authMethod: "password",
    });
  }

  /**
   * Records how a site signs an account in. A passwordless method needs no keychain item; a
   * password one keeps the password already saved (it is never asked for here).
   */
  async setMethod(input: MethodInput): Promise<VaultEntry> {
    const host = exactHost(input.host);
    const username = input.username.trim();
    if (!host) throw new Error("INVALID_HOST: give the site's address, like github.com");
    if (!username) throw new Error("INVALID_LOGIN: the account's email or username");
    if (!isAuthMethod(input.authMethod))
      throw new Error(`INVALID_AUTH_METHOD: one of ${AUTH_METHODS.join(", ")}`);
    const profile = profileKey(input.profile);
    const kept = (await this.#read()).find((entry) => same(entry, profile, host, username));
    return this.#upsert({
      profile,
      host,
      username: kept?.username ?? username,
      source: kept?.source ?? input.source ?? "agent",
      hasTotp: kept?.hasTotp ?? false,
      authMethod: input.authMethod,
      ...(kept?.linkedHosts?.length ? { linkedHosts: kept.linkedHosts } : {}),
    });
  }

  /** The sign-in methods saved for exactly this host and profile, newest first. No secrets. */
  async methods(browser: string | undefined, pageUrl: string): Promise<VaultMethod[]> {
    const host = exactHost(pageUrl);
    const profile = profileKey(browser);
    if (!host) return [];
    return (await this.#read())
      .filter((entry) => entry.profile === profile && offeredOn(entry, host))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => ({
        id: account(profile, entry.host, entry.username),
        username: entry.username,
        authMethod: entry.authMethod,
      }));
  }

  /** A login the agent made (a sign-up): saved without the model ever seeing the password. */
  async saveAgentLogin(input: {
    profile?: string;
    url: string;
    username: string;
    password: string;
    /** The site this sign-up was reached from, which signs in through this one. */
    linkedHost?: string;
  }): Promise<VaultEntry> {
    const host = exactHost(input.url);
    if (!host || !input.password) throw new Error("INVALID_LOGIN");
    const profile = profileKey(input.profile);
    const username = input.username.trim();
    await this.store.set(
      { service: VAULT_SERVICE, account: account(profile, host, username) },
      input.password,
    );
    const kept = (await this.#read()).find((entry) => same(entry, profile, host, username));
    const linked = exactHost(input.linkedHost ?? "");
    const linkedHosts = [
      ...new Set([...(kept?.linkedHosts ?? []), ...(linked && linked !== host ? [linked] : [])]),
    ];
    return this.#upsert({
      profile,
      host,
      username,
      ...(linkedHosts.length ? { linkedHosts } : {}),
      // A password change on a granted account keeps it the user's grant.
      source: kept?.source ?? "agent",
      hasTotp: kept?.hasTotp ?? false,
      // A password just saved means the site signs in with one.
      authMethod: "password",
    });
  }

  async remove(input: { profile?: string; host: string; username: string }): Promise<boolean> {
    const profile = profileKey(input.profile);
    const host = exactHost(input.host) ?? input.host;
    const entries = await this.#read();
    const kept = entries.filter((entry) => !same(entry, profile, host, input.username));
    const key = account(profile, host, input.username);
    await this.store.delete({ service: VAULT_SERVICE, account: key });
    await this.store.delete({ service: TOTP_SERVICE, account: key });
    await this.#write(kept);
    return kept.length !== entries.length;
  }

  /** The logins for exactly this host in this profile, passwords read from the keychain. */
  async logins(
    browser: string | undefined,
    pageUrl: string,
    wanted?: string,
  ): Promise<VaultLogin[]> {
    const host = exactHost(pageUrl);
    const profile = profileKey(browser);
    if (!host) return [];
    const match = wanted?.trim().toLowerCase();
    const entries = (await this.#read()).filter(
      (entry) =>
        entry.profile === profile &&
        offeredOn(entry, host) &&
        (!match || entry.username.toLowerCase() === match),
    );
    const logins: VaultLogin[] = [];
    for (const entry of entries) {
      const key = account(profile, entry.host, entry.username);
      const password = await this.store.get({ service: VAULT_SERVICE, account: key });
      if (password)
        logins.push({
          id: key,
          name: entry.host,
          username: entry.username,
          password,
          hasTotp: entry.hasTotp,
          authMethod: entry.authMethod,
        });
    }
    return logins;
  }

  /** A fresh code for an entry of exactly this host and profile; any other id gets none. */
  async totp(
    browser: string | undefined,
    pageUrl: string,
    id: string,
    at = Date.now(),
  ): Promise<string | undefined> {
    const host = exactHost(pageUrl);
    const profile = profileKey(browser);
    const entry = (await this.#read()).find(
      (item) => item.hasTotp && account(item.profile, item.host, item.username) === id,
    );
    if (!entry || !host || !offeredOn(entry, host) || entry.profile !== profile) return undefined;
    const secret = await this.store.get({ service: TOTP_SERVICE, account: id });
    return secret ? totpCode(secret, at) : undefined;
  }

  async #upsert(fields: Omit<VaultEntry, "updatedAt">): Promise<VaultEntry> {
    const entries = await this.#read();
    const entry: VaultEntry = { ...fields, updatedAt: new Date().toISOString() };
    const rest = entries.filter(
      (item) => !same(item, fields.profile, fields.host, fields.username),
    );
    await this.#write([...rest, entry]);
    return entry;
  }

  async #read(): Promise<VaultEntry[]> {
    try {
      const value = JSON.parse(await readFile(join(this.directory, INDEX), "utf8")) as {
        entries?: unknown;
      };
      return Array.isArray(value.entries) ? value.entries.filter(isEntry).map(withMethod) : [];
    } catch {
      return [];
    }
  }

  async #write(entries: VaultEntry[]): Promise<void> {
    await writeIndex(this.directory, INDEX, { version: 1, entries });
  }
}

/** Entries saved before sign-in methods were recorded sign in with a password. */
function withMethod(entry: VaultEntry): VaultEntry {
  return isAuthMethod(entry.authMethod) ? entry : { ...entry, authMethod: "password" };
}

function isEntry(value: unknown): value is VaultEntry {
  const entry = value as Partial<VaultEntry> | null;
  return (
    typeof entry?.profile === "string" &&
    typeof entry.host === "string" &&
    typeof entry.username === "string" &&
    (entry.source === "agent" || entry.source === "granted")
  );
}

/** Writes a JSON index readable only by the user, replacing the old one in one step. */
export async function writeIndex(directory: string, name: string, value: unknown): Promise<void> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600).catch(() => undefined);
}
