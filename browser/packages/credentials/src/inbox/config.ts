import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeIndex } from "../vault.js";
import type { Endpoint } from "./socket.js";

// Connected inboxes, as the user set them up in Manage → Sign-in. Only addresses, servers, the
// permission tier and the sender lists live here; the App Password is in the OS keychain.

export type InboxTier = "otp_verification" | "read_draft" | "full";
export type InboxPreset = "gmail" | "outlook" | "fastmail" | "icloud" | "custom";

export const INBOX_TIERS: readonly InboxTier[] = ["otp_verification", "read_draft", "full"];
export const INBOX_SERVICE = "graft-agent-inbox";
const INDEX = "agent-inbox.json";

export const PRESETS: Record<
  Exclude<InboxPreset, "custom">,
  { name: string; imap: Endpoint; smtp: Endpoint }
> = {
  gmail: {
    name: "Gmail",
    imap: { host: "imap.gmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls" },
  },
  outlook: {
    name: "Outlook",
    imap: { host: "outlook.office365.com", port: 993, security: "tls" },
    smtp: { host: "smtp-mail.outlook.com", port: 587, security: "starttls" },
  },
  fastmail: {
    name: "Fastmail",
    imap: { host: "imap.fastmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.fastmail.com", port: 465, security: "tls" },
  },
  icloud: {
    name: "iCloud",
    imap: { host: "imap.mail.me.com", port: 993, security: "tls" },
    smtp: { host: "smtp.mail.me.com", port: 587, security: "starttls" },
  },
};

/** How the inbox logs in. A record without one uses an App Password. */
export type InboxAuth =
  | { type: "password" }
  | { type: "oauth"; provider: "google" | "microsoft"; clientId: string; tokenEndpoint?: string };

export interface InboxCheck {
  ok: boolean;
  at: string;
  detail?: string;
}

export interface InboxRecord {
  address: string;
  preset: InboxPreset;
  /** The login name when it is not the address itself. */
  username?: string;
  imap: Endpoint;
  smtp: Endpoint;
  tier: InboxTier;
  allow: string[];
  block: string[];
  connectedAt: string;
  /** Absent means App Password. OAuth tokens live in the keychain, never here. */
  auth?: InboxAuth;
  lastCheck?: InboxCheck;
  /** Last message seen per watch key, for ₹0 email-arrival triggers. */
  watches?: Record<string, number>;
}

/** The preset's servers, or the custom ones given. */
export function endpointsFor(
  preset: InboxPreset,
  custom?: { imap?: Partial<Endpoint>; smtp?: Partial<Endpoint> },
): { imap: Endpoint; smtp: Endpoint } {
  if (preset !== "custom") return { imap: PRESETS[preset].imap, smtp: PRESETS[preset].smtp };
  const imap = completeEndpoint(custom?.imap, 993);
  const smtp = completeEndpoint(custom?.smtp, 465);
  return { imap, smtp };
}

function completeEndpoint(value: Partial<Endpoint> | undefined, port: number): Endpoint {
  const host = serverHost(value?.host);
  const number = serverPort(value?.port ?? port);
  const security = value?.security ?? (number === 587 || number === 143 ? "starttls" : "tls");
  return { host, port: number, security };
}

function serverHost(value: string | undefined): string {
  const host = value?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9.-]+$|^::1$/.test(host))
    throw new Error("INVALID_MAIL_SERVER: give the server's host name");
  return host;
}

function serverPort(value: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535)
    throw new Error("INVALID_MAIL_SERVER: port");
  return number;
}

/** The preset an address most likely uses, for the Connect form's first guess. */
export function presetFor(address: string): InboxPreset {
  const domain = address.split("@")[1]?.toLowerCase() ?? "";
  if (/^(gmail|googlemail)\.com$/.test(domain)) return "gmail";
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain)) return "outlook";
  if (/^(fastmail\.(com|fm)|messagingengine\.com)$/.test(domain)) return "fastmail";
  if (/^(icloud|me|mac)\.com$/.test(domain)) return "icloud";
  return "custom";
}

export function isTier(value: unknown): value is InboxTier {
  return INBOX_TIERS.includes(value as InboxTier);
}

/** Sender list entries: an address (a@b.com) or a whole domain (b.com or @b.com). */
export function senderList(values: readonly unknown[] | undefined): string[] {
  return [
    ...new Set(
      (values ?? [])
        .map((value) => String(value).trim().toLowerCase().replace(/^@/, ""))
        .filter((value) => /^[^\s@]+@[a-z0-9.-]+\.[a-z]+$|^[a-z0-9.-]+\.[a-z]+$/.test(value)),
    ),
  ].slice(0, 200);
}

export function senderListed(address: string, list: readonly string[]): boolean {
  const lower = address.toLowerCase();
  const domain = lower.split("@")[1] ?? "";
  return list.some((entry) =>
    entry.includes("@") ? entry === lower : domain === entry || domain.endsWith("." + entry),
  );
}

export async function readInboxes(directory: string): Promise<InboxRecord[]> {
  try {
    const value = JSON.parse(await readFile(join(directory, INDEX), "utf8")) as {
      inboxes?: unknown;
    };
    return Array.isArray(value.inboxes)
      ? (value.inboxes as InboxRecord[]).filter(
          (item) => typeof item?.address === "string" && isTier(item.tier),
        )
      : [];
  } catch {
    return [];
  }
}

export async function writeInboxes(directory: string, inboxes: InboxRecord[]): Promise<void> {
  await writeIndex(directory, INDEX, { version: 1, inboxes });
}
