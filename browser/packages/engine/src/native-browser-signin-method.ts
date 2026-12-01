import type { SignInResult } from "./native-browser-signin.js";
import { scanFields, submitForm, typeInto, waitForChange } from "./native-browser-signin-page.js";
import { agentInboxCode, openVerifyLinkOnPage } from "./native-browser-signin-extras.js";
import { waitForInboxCode } from "./native-browser-inbox-code.js";
import { rememberSecrets } from "./native-browser-secrets.js";
import { typeCodeBoxes } from "./native-browser-signin-page.js";
import { signInWithGoogleInTab, type GoogleResult } from "./native-browser-signin-google.js";

// The sign-in method Agent Accounts remembers for a site decides bu.signIn()'s path before it
// looks for a password field: a code or a link mailed to the Agent Inbox, Google's button, or a
// phone the agent cannot reach. A password site keeps the password path it always had.

export type AuthMethod = "password" | "email-otp" | "magic-link" | "google" | "phone-only";
export const AUTH_METHODS: readonly AuthMethod[] = [
  "password",
  "email-otp",
  "magic-link",
  "google",
  "phone-only",
];

export interface SavedMethod {
  id: string;
  username: string;
  authMethod: AuthMethod;
}

type Ask = (request: unknown) => Promise<unknown>;

export function isAuthMethod(value: unknown): value is AuthMethod {
  return AUTH_METHODS.includes(value as AuthMethod);
}

/**
 * The method to sign in with: the one the agent asked for, else the saved one for the account it
 * named, else the newest saved one. Undefined: nothing saved, so the password path runs.
 */
export function chooseMethod(
  saved: SavedMethod[],
  account: string | undefined,
  asked: unknown,
): SavedMethod | undefined {
  const want = account?.trim().toLowerCase();
  const entry = want ? saved.find((item) => item.username.toLowerCase() === want) : saved[0];
  if (isAuthMethod(asked))
    return { id: entry?.id ?? "", username: entry?.username ?? account ?? "", authMethod: asked };
  return entry;
}

export async function savedMethods(ask: Ask, url: string): Promise<SavedMethod[]> {
  const answer = (await ask({ credential: "methods", url }).catch(() => undefined)) as
    { methods?: unknown } | undefined;
  return Array.isArray(answer?.methods)
    ? (answer.methods as SavedMethod[]).filter((item) => isAuthMethod(item?.authMethod))
    : [];
}

/** Records how this site signed the account in, so the next bu.signIn() goes straight there. */
export async function rememberMethod(
  ask: Ask,
  url: string,
  username: string | undefined,
  authMethod: AuthMethod,
): Promise<boolean> {
  if (!username?.trim()) return false;
  const answer = (await ask({ credential: "save-method", url, username, authMethod }).catch(
    () => undefined,
  )) as { saved?: unknown } | undefined;
  return answer?.saved === true;
}

const PHONE_DETAIL =
  "this site signs in with a code sent to a phone the agent cannot reach; bu.handoff('Please sign in', {kind: 'auth'})";

/** Runs a saved passwordless method; undefined means the password path should run instead. */
export async function signInByMethod(
  tabId: number,
  method: SavedMethod,
  context: { site: string; url: string; ask: Ask },
): Promise<SignInResult | undefined> {
  const base = { site: context.site, provider: "Agent Accounts", method: method.authMethod };
  const account = method.username ? { account: method.username } : {};
  switch (method.authMethod) {
    case "phone-only":
      return { ...base, ...account, signedIn: false, reason: "PHONE_ONLY", detail: PHONE_DETAIL };
    case "google":
      return googleOutcome(
        await signInWithGoogleInTab(tabId, method.username || undefined),
        base,
        context,
      );
    case "email-otp":
    case "magic-link":
      return { ...base, ...account, ...(await passwordless(tabId, method, context)) };
    default:
      return undefined;
  }
}

async function googleOutcome(
  result: GoogleResult,
  base: { site: string; provider: string; method: AuthMethod },
  context: { url: string; ask: Ask },
): Promise<SignInResult> {
  if (result.signedIn && result.account)
    await rememberMethod(context.ask, context.url, result.account, "google");
  return { ...base, ...result, provider: "google" };
}

/** Email in, then the code or the link the site mails to the Agent Inbox. */
async function passwordless(
  tabId: number,
  method: SavedMethod,
  context: { site: string; url: string; ask: Ask },
): Promise<Pick<SignInResult, "signedIn" | "reason" | "detail">> {
  const since = Date.now();
  let fields = await scanFields(tabId);
  if (fields?.user && method.username) {
    if (fields.userValue !== method.username) await typeInto(tabId, "user", method.username);
    await submitForm(tabId);
    fields = (await waitForChange(tabId, fields)) ?? fields;
  }
  if (fields?.captcha) return { signedIn: false, reason: "CAPTCHA" };
  if (method.authMethod === "magic-link") {
    const opened = await openVerifyLinkOnPage(tabId, { waitMs: 120_000 }, context.ask);
    return opened.opened
      ? { signedIn: true }
      : {
          signedIn: false,
          reason: "NO_VERIFY_LINK",
          detail: "no sign-in link arrived in the Agent Inbox",
        };
  }
  if (!fields?.code) return { signedIn: false, reason: "NO_SIGN_IN_FORM" };
  const code =
    (await agentInboxCode(context.ask, fields.url, since, 120_000)) ??
    (await waitForInboxCode(context.site, { since, waitMs: 30_000 }))?.code;
  if (!code) return { signedIn: false, reason: "NEEDS_CODE" };
  rememberSecrets([code]);
  if (fields.codeBoxes) await typeCodeBoxes(tabId, code, fields.codeBoxes);
  else await typeInto(tabId, "code", code);
  await submitForm(tabId);
  const after = await waitForChange(tabId, fields);
  return after?.code
    ? { signedIn: false, reason: "SAVED_LOGIN_REJECTED", detail: "the site refused the code" }
    : { signedIn: true };
}

/**
 * bu.saveAccount({method, account}): records how the current site signs the account in (no
 * password: a password account is saved by the sign-up's own submit, from the engine).
 */
export async function saveAccountMethod(
  tabId: number,
  request: Record<string, unknown>,
  ask: Ask,
): Promise<{ saved: boolean; site: string; method: AuthMethod; account: string }> {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ?? "";
  const site = siteOf(url);
  if (!site) throw new Error("INVALID_TARGET: needs the site's own http(s) page");
  const method = request.method;
  if (!isAuthMethod(method))
    throw new Error(
      `INVALID_INPUT: bu.saveAccount method must be one of ${AUTH_METHODS.join(", ")}`,
    );
  const account = typeof request.account === "string" ? request.account.trim().slice(0, 200) : "";
  if (!account)
    throw new Error("INVALID_INPUT: bu.saveAccount needs {account}: the email or username");
  return { saved: await rememberMethod(ask, url, account, method), site, method, account };
}

function siteOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

// The second-step method the user picked on this site (text, email, authenticator, passkey),
// remembered per site by the machine (credentials/challenge-methods.ts), so a site that offers
// several is not asked about every time. Only the method name travels, never a code.
export type ChallengeMethod = "sms" | "email" | "authenticator" | "passkey";
const CHALLENGE_METHODS: readonly ChallengeMethod[] = ["sms", "email", "authenticator", "passkey"];

export function isChallengeMethodName(value: unknown): value is ChallengeMethod {
  return CHALLENGE_METHODS.includes(value as ChallengeMethod);
}

/** The remembered second-step method for this site, when there is one. */
export async function preferredChallenge(
  ask: Ask,
  url: string,
): Promise<ChallengeMethod | undefined> {
  const answer = (await ask({ credential: "challenge-method", url }).catch(() => undefined)) as
    { method?: unknown } | undefined;
  return isChallengeMethodName(answer?.method) ? answer.method : undefined;
}

/** Records the second-step method the user picked on this site. */
export async function rememberChallenge(ask: Ask, url: string, method: unknown): Promise<boolean> {
  if (!isChallengeMethodName(method)) return false;
  const answer = (await ask({ credential: "save-challenge-method", url, method }).catch(
    () => undefined,
  )) as { saved?: unknown } | undefined;
  return answer?.saved === true;
}

/** A sign-in that stopped for a code names the method the user picked here before. */
export async function withChallengeMethod<T extends { reason?: string; challengeMethod?: string }>(
  result: T,
  ask: Ask,
  url: string,
  picked: unknown,
): Promise<T> {
  if (picked !== undefined) await rememberChallenge(ask, url, picked);
  if (result.reason !== "NEEDS_CODE") return result;
  const method = isChallengeMethodName(picked) ? picked : await preferredChallenge(ask, url);
  return method ? { ...result, challengeMethod: method } : result;
}
