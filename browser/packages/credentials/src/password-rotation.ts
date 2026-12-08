import { randomInt } from "node:crypto";
import { hostOf } from "./match.js";

// Safe password rotation for an Agent Accounts login. The site's own change page comes from
// `/.well-known/change-password` (a redirect to the real page). The new password is kept as
// *pending* before the form is sent, so a crash mid-change never loses it; it becomes the saved
// password only once the site confirms, and is thrown away (the old one kept) when it does not.

export type RotationState = "idle" | "resolved" | "pending" | "confirmed" | "rolled-back";

export interface RotationRules {
  minLength?: number;
  maxLength?: number;
  /** The site's `passwordrules` attribute, when the form has one. */
  passwordRules?: string;
}

export interface RotationStore {
  /** The password the login uses now. */
  current(): Promise<string>;
  save(password: string): Promise<void>;
}

type Fetcher = (url: string, init: { method: string; redirect: "manual" }) => Promise<Response>;

/** The site's change-password page: where `/.well-known/change-password` redirects, if it does. */
export async function changePasswordUrl(
  siteUrl: string,
  fetcher: Fetcher = (url, init) => fetch(url, init),
): Promise<string | null> {
  const host = hostOf(siteUrl);
  if (!host) return null;
  const wellKnown = `https://${host}/.well-known/change-password`;
  const response = await fetcher(wellKnown, { method: "GET", redirect: "manual" });
  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location) {
    const target = new URL(location, wellKnown);
    // A change page on another site is not this site's: never follow it there.
    if (target.protocol !== "https:" || hostOf(target.href) !== host) return null;
    return target.href;
  }
  return response.status === 200 ? wellKnown : null;
}

/** A new password that fits the site's length rules and the `passwordrules` it states. */
export function newPassword(rules: RotationRules = {}): string {
  const fromRules = /minlength:\s*(\d+)/.exec(rules.passwordRules ?? "")?.[1];
  const maxFromRules = /maxlength:\s*(\d+)/.exec(rules.passwordRules ?? "")?.[1];
  const max = Math.min(rules.maxLength ?? 64, Number(maxFromRules ?? 64));
  const min = Math.max(rules.minLength ?? 0, Number(fromRules ?? 0), 16);
  const length = Math.max(8, Math.min(max, Math.max(min, 20)));
  const sets = ["abcdefghjkmnpqrstuvwxyz", "ABCDEFGHJKMNPQRSTUVWXYZ", "23456789", "-_.!@#"];
  const all = sets.join("");
  const chars = sets.map((set) => set[randomInt(set.length)] ?? "a");
  while (chars.length < length) chars.push(all[randomInt(all.length)] ?? "a");
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] ?? "a", chars[i] ?? "a"];
  }
  return chars.join("");
}

export class PasswordRotation {
  state: RotationState = "idle";
  changeUrl: string | null = null;
  #previous: string | undefined;
  #pending: string | undefined;

  constructor(private readonly store: RotationStore) {}

  resolved(url: string | null): void {
    this.#expect("idle");
    if (!url) throw new Error("NO_CHANGE_PAGE: the site names no change-password page");
    this.changeUrl = url;
    this.state = "resolved";
  }

  /** Keeps the old password and saves the new one as pending, before the form is sent. */
  async begin(rules?: RotationRules): Promise<{ oldPassword: string; newPassword: string }> {
    this.#expect("resolved");
    this.#previous = await this.store.current();
    this.#pending = newPassword(rules);
    this.state = "pending";
    return { oldPassword: this.#previous, newPassword: this.#pending };
  }

  /** The site took the new password: it becomes the saved one. */
  async confirm(): Promise<void> {
    this.#expect("pending");
    await this.store.save(this.#pending ?? "");
    this.#clear("confirmed");
  }

  /** The site refused or the outcome is unclear: the old password stays saved. */
  async rollback(): Promise<void> {
    this.#expect("pending");
    if (this.#previous !== undefined) await this.store.save(this.#previous);
    this.#clear("rolled-back");
  }

  #clear(state: RotationState): void {
    this.#previous = undefined;
    this.#pending = undefined;
    this.state = state;
  }

  #expect(state: RotationState): void {
    if (this.state !== state)
      throw new Error(`ROTATION_STATE: expected ${state}, the rotation is ${this.state}`);
  }
}
