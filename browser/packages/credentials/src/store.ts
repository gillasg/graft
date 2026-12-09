import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostOf } from "./match.js";

/**
 * How a site signs an account in: a password form (filled by Chrome's own password manager), a
 * code or link mailed to the user's own webmail, Google's "Continue with Google", or a phone the
 * agent cannot reach (handed to the user).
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

/** Methods that sign in with no password. */
export function passwordless(method: AuthMethod): boolean {
  return method !== "password";
}

/** A site's sign-in method with no secret. */
export interface VaultMethod {
  id: string;
  username: string;
  authMethod: AuthMethod;
}

export function profileKey(browser?: string): string {
  const name = browser?.trim();
  return name ? name.slice(0, 80) : "default";
}

/** The exact host (lower case, without www.). */
export function exactHost(value: string): string | undefined {
  return hostOf(value);
}

export async function writeIndex(directory: string, name: string, value: unknown): Promise<void> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600).catch(() => undefined);
}
