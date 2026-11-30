// Which second-step method the user picked on each site (text message, email, authenticator app
// or passkey), so a site that offers several is not asked about again. Only the method name is
// kept, never a code or the address it was sent to.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { exactHost, profileKey, writeIndex } from "./vault.js";

export type ChallengeMethod = "sms" | "email" | "authenticator" | "passkey";
export const CHALLENGE_METHODS: readonly ChallengeMethod[] = [
  "sms",
  "email",
  "authenticator",
  "passkey",
];

export function isChallengeMethod(value: unknown): value is ChallengeMethod {
  return typeof value === "string" && (CHALLENGE_METHODS as readonly string[]).includes(value);
}

export interface ChallengeChoice {
  profile: string;
  host: string;
  method: ChallengeMethod;
  updatedAt: string;
}

const INDEX = "challenge-methods.json";

export class ChallengeMethodMemory {
  constructor(private readonly directory: string) {}

  /** The remembered method for this site, when the site still offers it. */
  async preferred(
    site: string,
    offered: readonly ChallengeMethod[] = CHALLENGE_METHODS,
    browser?: string,
  ): Promise<ChallengeMethod | undefined> {
    const host = requireHost(site);
    const profile = profileKey(browser);
    const choice = (await this.read()).find(
      (entry) => entry.profile === profile && entry.host === host,
    );
    return choice && offered.includes(choice.method) ? choice.method : undefined;
  }

  async remember(
    site: string,
    method: ChallengeMethod,
    browser?: string,
  ): Promise<ChallengeChoice> {
    if (!isChallengeMethod(method)) throw new Error(`Unknown challenge method: ${String(method)}`);
    const host = requireHost(site);
    const profile = profileKey(browser);
    const choice = { profile, host, method, updatedAt: new Date().toISOString() };
    const rest = (await this.read()).filter(
      (entry) => !(entry.profile === profile && entry.host === host),
    );
    await writeIndex(this.directory, INDEX, { version: 1, choices: [...rest, choice] });
    return choice;
  }

  async forget(site: string, browser?: string): Promise<boolean> {
    const host = requireHost(site);
    const profile = profileKey(browser);
    const all = await this.read();
    const rest = all.filter((entry) => !(entry.profile === profile && entry.host === host));
    if (rest.length === all.length) return false;
    await writeIndex(this.directory, INDEX, { version: 1, choices: rest });
    return true;
  }

  private async read(): Promise<ChallengeChoice[]> {
    try {
      const parsed = JSON.parse(await readFile(join(this.directory, INDEX), "utf8")) as {
        choices?: unknown;
      };
      return Array.isArray(parsed.choices) ? parsed.choices.filter(isChoice) : [];
    } catch {
      return [];
    }
  }
}

function requireHost(site: string): string {
  const host = exactHost(site);
  if (!host) throw new Error(`Not a site: ${site}`);
  return host;
}

function isChoice(value: unknown): value is ChallengeChoice {
  const entry = value as Partial<ChallengeChoice> | null;
  return (
    typeof entry?.profile === "string" &&
    typeof entry.host === "string" &&
    isChallengeMethod(entry.method)
  );
}
