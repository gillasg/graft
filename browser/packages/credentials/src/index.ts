import { hostOf } from "./match.js";
import { KeychainUnavailable, OsKeychain, type SecretStore } from "./keychain/index.js";
import { AgentVault, isAuthMethod, type AuthMethod, type VaultMethod } from "./vault.js";
import { AgentInbox } from "./inbox/service.js";
import { VaultGrants } from "./grants.js";
import { changePasswordUrl } from "./password-rotation.js";
import {
  beginRotation,
  finishRotation,
  type RotationAnswer,
  type RotationRequest,
} from "./rotation-requests.js";
import {
  ChallengeMethodMemory,
  isChallengeMethod,
  type ChallengeMethod,
} from "./challenge-methods.js";

export { hostOf, sameSite } from "./match.js";
export * from "./keychain/index.js";
export * from "./totp.js";
export * from "./vault.js";
export * from "./challenge-methods.js";
export * from "./grants.js";
export * from "./password-rotation.js";
export type { RotationAnswer, RotationRequest } from "./rotation-requests.js";
export * from "./inbox/index.js";

// What the browser engine asks the machine for while it signs the agent in. The engine sends the
// page's real address; the answer goes back to the engine, which types it into the page and
// hands the agent only the outcome. Cells cannot send these requests themselves: the engine
// refuses any `credential` request that comes from agent code.
//
// The only store is Agent Accounts in the OS keychain: accounts the agent made and
// accounts the user granted it. The user's personal password manager is never connected.

export const AGENT_PASSWORD_MANAGER = "Agent Accounts";

export type CredentialRequest =
  | { credential: "login"; url: string; account?: string; turn?: string }
  /** Where the site lets a signed-in user change the password (`/.well-known/change-password`). */
  | { credential: "change-password-url"; url: string }
  | { credential: "totp"; url: string; id: string }
  | {
      credential: "save";
      url: string;
      username: string;
      password: string;
      name?: string;
      /** Who typed it: only a login the agent made is kept; a person's own is never taken. */
      source?: "agent" | "user";
      /** The site the tab came from that signs in through this one (the engine decides). */
      linkedFrom?: string;
    }
  /** Whether this profile keeps the agent's logins (null: none, so Chrome's prompt is the way). */
  | { credential: "manager"; url: string }
  /** A one-time code the site being signed into just mailed to the Agent Inbox. */
  | { credential: "inbox-code"; url: string; since?: number; waitMs?: number }
  /** A verification link on the site's own domain, mailed to the Agent Inbox just now. */
  | { credential: "inbox-link"; url: string; since?: number; waitMs?: number }
  /** How this site signs its saved accounts in (no secrets): bu.signIn() reads it first. */
  | { credential: "methods"; url: string }
  /** Record how this site signs an account in (a passwordless one keeps no password). */
  | { credential: "save-method"; url: string; username: string; authMethod: AuthMethod }
  /** The second-step method (sms, email, authenticator, passkey) the user picked on this site. */
  | { credential: "challenge-method"; url: string }
  | { credential: "save-challenge-method"; url: string; method: ChallengeMethod }
  /** bu.changePassword(): the pending new password, then the site's answer (confirm/rollback). */
  | RotationRequest;

export type CredentialError = "KEYCHAIN_UNAVAILABLE" | "NO_SAVED_LOGIN" | "GRANT_REFUSED";

export interface LoginAnswer {
  provider: string | null;
  error?: CredentialError;
  detail?: string;
  logins: { id: string; name: string; username: string; password: string; hasTotp: boolean }[];
}

const KINDS = new Set([
  "login",
  "totp",
  "save",
  "manager",
  "inbox-code",
  "inbox-link",
  "methods",
  "save-method",
  "challenge-method",
  "save-challenge-method",
  "change-password-url",
  "rotation-begin",
  "rotation-finish",
]);

export function isCredentialRequest(value: unknown): value is CredentialRequest {
  const request = value as { credential?: unknown; url?: unknown } | null;
  return KINDS.has(String(request?.credential)) && typeof request?.url === "string";
}

/** The keychain this machine uses, unless a caller (a test) brings its own. */
export function secretStoreFor(directory: string, store?: SecretStore): SecretStore {
  return store ?? new OsKeychain({ directory });
}

export type CredentialAnswer =
  | LoginAnswer
  | { code: string | null }
  | { url: string | null }
  | { saved: boolean; provider: string | null; error?: CredentialError }
  | { provider: string | null }
  | { methods: VaultMethod[] }
  | { method: ChallengeMethod | null }
  | RotationAnswer;

export async function handleCredentialRequest(
  request: CredentialRequest,
  directory: string,
  store?: SecretStore,
  /** The named Chrome profile the sign-in runs in: each profile has its own accounts. */
  browser?: string,
): Promise<CredentialAnswer> {
  const host = hostOf(request.url);
  if (!host) throw new Error("INVALID_TARGET: sign-in needs an http(s) page");
  const secrets = secretStoreFor(directory, store);
  const vault = new AgentVault(directory, secrets);
  switch (request.credential) {
    case "manager":
      return { provider: (await secrets.status()).available ? AGENT_PASSWORD_MANAGER : null };
    case "totp":
      return {
        code: (await vault.totp(browser, request.url, request.id).catch(() => undefined)) ?? null,
      };
    case "save":
      return saveLogin(vault, secrets, request, browser);
    case "inbox-code":
    case "inbox-link":
      return inboxAnswer(new AgentInbox(directory, secrets), request, host);
    case "methods":
      return { methods: await vault.methods(browser, request.url).catch(() => []) };
    case "save-method":
      return saveMethod(vault, request, browser);
    case "challenge-method":
      return {
        method:
          (await new ChallengeMethodMemory(directory)
            .preferred(request.url, undefined, browser)
            .catch(() => undefined)) ?? null,
      };
    case "save-challenge-method":
      return saveChallenge(directory, request, browser);
    case "change-password-url":
      return { url: await changePasswordUrl(request.url).catch(() => null) };
    case "rotation-begin":
      return beginRotation(vault, request, browser);
    case "rotation-finish":
      return finishRotation(request, browser);
    default:
      return loginAnswer(vault, secrets, request, browser, new VaultGrants(directory));
  }
}

async function loginAnswer(
  vault: AgentVault,
  secrets: SecretStore,
  request: Extract<CredentialRequest, { credential: "login" }>,
  browser: string | undefined,
  grants: VaultGrants,
): Promise<LoginAnswer> {
  try {
    const logins = await vault.logins(browser, request.url, request.account);
    if (logins.length) {
      const grant = await grants.release(hostOf(request.url) ?? request.url, request.turn);
      if (!grant.ok)
        return {
          provider: AGENT_PASSWORD_MANAGER,
          error: "GRANT_REFUSED",
          detail: `Agent Accounts refused this release (${grant.reason}).`,
          logins: [],
        };
    }
    // No keychain at all is its own answer: the user is told why, not just "no login".
    const status = logins.length ? undefined : await secrets.status();
    if (status && !status.available) throw new KeychainUnavailable(status.detail);
    if (!logins.length)
      return { provider: AGENT_PASSWORD_MANAGER, error: "NO_SAVED_LOGIN", logins: [] };
    return { provider: AGENT_PASSWORD_MANAGER, logins };
  } catch (error) {
    return unavailable(error);
  }
}

async function saveLogin(
  vault: AgentVault,
  secrets: SecretStore,
  request: Extract<CredentialRequest, { credential: "save" }>,
  browser: string | undefined,
): Promise<{ saved: boolean; provider: string | null; error?: CredentialError }> {
  // A password a person typed is theirs: it stays with Chrome, never in the agent's store.
  if (request.source === "user") return { saved: false, provider: null };
  try {
    await vault.saveAgentLogin({
      ...(browser ? { profile: browser } : {}),
      url: request.url,
      username: request.username,
      password: request.password,
      ...(request.linkedFrom ? { linkedHost: request.linkedFrom } : {}),
    });
    return { saved: true, provider: AGENT_PASSWORD_MANAGER };
  } catch {
    // Only the reason: never the error text, which could quote what was being saved. A keychain
    // that answers but refused (locked) names itself, so the user is asked to unlock it and Done
    // saves again; no keychain at all leaves Chrome's own prompt as the way to keep it.
    const reachable = (await secrets.status().catch(() => undefined))?.available === true;
    return {
      saved: false,
      provider: reachable ? AGENT_PASSWORD_MANAGER : null,
      error: "KEYCHAIN_UNAVAILABLE",
    };
  }
}

async function saveMethod(
  vault: AgentVault,
  request: Extract<CredentialRequest, { credential: "save-method" }>,
  browser: string | undefined,
): Promise<{ saved: boolean; provider: string | null; error?: CredentialError }> {
  if (!isAuthMethod(request.authMethod) || !request.username?.trim())
    return { saved: false, provider: AGENT_PASSWORD_MANAGER };
  await vault.setMethod({
    ...(browser ? { profile: browser } : {}),
    host: request.url,
    username: request.username,
    authMethod: request.authMethod,
  });
  return { saved: true, provider: AGENT_PASSWORD_MANAGER };
}

async function saveChallenge(
  directory: string,
  request: Extract<CredentialRequest, { credential: "save-challenge-method" }>,
  browser: string | undefined,
): Promise<{ saved: boolean; provider: string | null }> {
  if (!isChallengeMethod(request.method)) return { saved: false, provider: null };
  await new ChallengeMethodMemory(directory).remember(request.url, request.method, browser);
  return { saved: true, provider: null };
}

async function inboxAnswer(
  inbox: AgentInbox,
  request: Extract<CredentialRequest, { credential: "inbox-code" | "inbox-link" }>,
  host: string,
): Promise<{ code: string | null } | { url: string | null }> {
  if (!(await inbox.list()).length)
    return request.credential === "inbox-code" ? { code: null } : { url: null };
  const wait = {
    host,
    ...(request.since ? { since: request.since } : {}),
    ...(request.waitMs !== undefined ? { waitMs: request.waitMs } : {}),
  };
  if (request.credential === "inbox-code")
    return { code: (await inbox.waitCode(wait).catch(() => undefined))?.code ?? null };
  return { url: (await inbox.waitLink(wait).catch(() => undefined))?.url ?? null };
}

function unavailable(error: unknown): LoginAnswer {
  const detail =
    error instanceof KeychainUnavailable ? error.message : "the OS keychain did not answer";
  return {
    provider: null,
    error: "KEYCHAIN_UNAVAILABLE",
    detail: detail.slice(0, 200),
    logins: [],
  };
}
