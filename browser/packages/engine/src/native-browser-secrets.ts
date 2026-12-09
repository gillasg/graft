// Passwords and one-time codes the agent must never read: the ones a password-manager sign-in
// types, and the ones a person typed into a page the agent works in. Everything that leaves the
// engine for agent code (step results, errors, call answers, network recordings) has them
// replaced, whatever field they sit in. They are kept in memory only (chrome.storage.session
// survives a service worker restart, never touches disk and is closed to pages and the sandbox),
// and expire: a one-time code after 5 minutes, a password after 12 hours. Payment card numbers
// (spaced or dashed, Luhn-checked) are removed whether or not they were remembered.
import { maskTokenPatterns } from "./token-patterns.js";

const KEY = "graft-secrets";
const MAX = 200;
export const CODE_TTL_MS = 5 * 60_000;
export const PASSWORD_TTL_MS = 12 * 3_600_000;
/** Each remembered value and when it expires. */
const secrets = new Map<string, number>();
let loaded: Promise<void> | undefined;
let clock: () => number = Date.now;

/** Tests move time forward. */
export function setSecretClock(now: () => number): void {
  clock = now;
}

function ttlOf(value: string): number {
  return /^\d{4,8}$/.test(value) ? CODE_TTL_MS : PASSWORD_TTL_MS;
}

function expire(): void {
  const now = clock();
  for (const [value, until] of secrets) if (until <= now) secrets.delete(value);
}

function session(): chrome.storage.StorageArea | undefined {
  return (globalThis as { chrome?: typeof chrome }).chrome?.storage?.session;
}

function load(): Promise<void> {
  loaded ??= (async () => {
    const stored = await session()
      ?.get(KEY)
      .catch(() => undefined);
    const values = stored?.[KEY];
    if (!Array.isArray(values)) return;
    for (const item of values as unknown[])
      if (Array.isArray(item)) secrets.set(String(item[0]), Number(item[1]) || 0);
      // Stored before values expired: give them the shortest life.
      else secrets.set(String(item), clock() + CODE_TTL_MS);
  })();
  return loaded;
}

export function rememberSecrets(values: readonly string[]): void {
  let added = false;
  expire();
  for (const value of values)
    if (value.length >= 4) {
      secrets.delete(value);
      secrets.set(value, clock() + ttlOf(value));
      added = true;
    }
  if (!added) return;
  while (secrets.size > MAX) secrets.delete(secrets.keys().next().value as string);
  void load().then(() =>
    session()
      ?.set({ [KEY]: [...secrets] })
      .catch(() => undefined),
  );
}

/** Every way a value commonly shows up in text: as typed, URL- or form-encoded, JSON, base64. */
function formsOf(value: string): string[] {
  const forms = new Set([
    value,
    encodeURIComponent(value),
    encodeURIComponent(value).replace(/%20/g, "+"),
    new URLSearchParams({ v: value }).toString().slice(2),
    JSON.stringify(value).slice(1, -1),
  ]);
  forms.add(btoa(String.fromCharCode(...new TextEncoder().encode(value))).replace(/=+$/, ""));
  return [...forms].filter((form) => form.length >= 4);
}

const CARD = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;

/** Payment card numbers, as typed or spaced or dashed; Luhn keeps order ids and phone numbers. */
export function hideCards(text: string): string {
  return text.replace(CARD, (match) => (isCard(match) ? "[card removed]" : match));
}

// A bare digit run is a card only at card lengths with a card network prefix, so 19-digit post
// ids and long order numbers stay; a spaced or dashed run only needs the checksum.
const CARD_PREFIX = /^(4|5[1-5]|2[2-7]|3[47]|3[0689]|6(?:011|5|4[4-9]|2))/;

function isCard(match: string): boolean {
  const digits = match.replace(/\D/g, "");
  if (!luhn(digits)) return false;
  return digits !== match || (digits.length <= 16 && CARD_PREFIX.test(digits));
}

function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^[2-6]/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

// Token shapes live in token-patterns.ts (pure, so the realm program can share it);
// re-exported here because this module is where step-output scrubbing happens.
export { maskTokenPatterns } from "./token-patterns.js";

export function hideSecrets(text: string): string {
  if (!text) return text;
  expire();
  let out = maskTokenPatterns(hideCards(text));
  for (const value of secrets.keys()) {
    // A numeric code also appears as an id in link paths (/p/311738); only the query keeps it.
    const replace = (part: string) => {
      for (const form of formsOf(value))
        if (part.includes(form)) part = part.split(form).join("[removed]");
      return part;
    };
    out = /^\d+$/.test(value) ? outsideUrlPaths(out, replace) : replace(out);
  }
  return out;
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;

function outsideUrlPaths(text: string, mask: (part: string) => string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    const url = match[0];
    const cut = url.search(/[?#]/);
    out +=
      mask(text.slice(last, start)) + (cut < 0 ? url : url.slice(0, cut) + mask(url.slice(cut)));
    last = start + url.length;
  }
  return out + mask(text.slice(last));
}

function scrub(value: unknown, depth: number): unknown {
  if (typeof value === "string") return hideSecrets(value);
  if (!value || typeof value !== "object" || depth > 40) return value;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1));
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[hideSecrets(key)] = scrub(item, depth + 1);
  return out;
}

/** The value with every remembered secret removed from every string in it. */
export async function scrubSecrets<T>(value: T): Promise<T> {
  await load();
  return scrub(value, 0) as T;
}

/** An error whose message no longer carries a secret. */
export async function scrubError(error: unknown): Promise<unknown> {
  await load();
  if (!(error instanceof Error)) return error;
  error.message = hideSecrets(error.message);
  if (error.stack) error.stack = hideSecrets(error.stack);
  return error;
}
