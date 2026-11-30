import { earlierIdentity } from "./native-browser-vault.js";
import { rememberMethod } from "./native-browser-signin-method.js";

// A sign-up or sign-in with no password (MakeMyTrip mails a code, Substack mails a link) has no
// password for the vault to save, so it used to leave nothing in Agent Accounts and the next
// bu.signIn() hit NO_SAVED_LOGIN. Once bu.fillCode or bu.openVerifyLink finishes such a flow, the
// email the agent typed on that site is saved with its method, so bu.signIn() can do it again.

type Ask = (request: unknown) => Promise<unknown>;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[A-Za-z]{2,24}$/;

export type PasswordlessMethod = "email-otp" | "magic-link";

/** The method a finished email step proves, or undefined when it did not go through. */
export function passwordlessMethodOf(result: unknown): PasswordlessMethod | undefined {
  if (!result || typeof result !== "object") return undefined;
  const value = result as { filled?: unknown; opened?: unknown };
  if (value.filled === true) return "email-otp";
  if (value.opened === true) return "magic-link";
  return undefined;
}

export function siteOfUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/**
 * Saves the account a passwordless email step just finished. `url` is the page the step ran on
 * (before a link navigated away). Returns true when Agent Accounts saved it.
 */
export async function rememberPasswordless(
  tabId: number,
  url: string,
  result: unknown,
  ask: Ask,
): Promise<boolean> {
  const method = passwordlessMethodOf(result);
  const site = siteOfUrl(url);
  if (!method || !site) return false;
  const email = earlierIdentity(tabId, site).trim();
  if (!EMAIL.test(email)) return false;
  return rememberMethod(ask, url, email, method);
}
