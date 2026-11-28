import type { SignInSettingsPayload, SignInSettingsResult } from "@graft/protocol";

// What Manage → Sign-in shows and sends. The page never holds a secret after a change: a typed
// password is sent once with the change and the form is cleared.

export type SignInState = SignInSettingsResult;
export type SignInChange = SignInSettingsPayload;
export type SignInAccount = SignInSettingsResult["accounts"][number];
export type SignInInbox = SignInSettingsResult["inboxes"][number];
export type SignInTierName = SignInInbox["tier"];

export const TIERS: ReadonlyArray<{ tier: SignInTierName; label: string; detail: string }> = [
  {
    tier: "otp_verification",
    label: "OTP & verification",
    detail:
      "Only sign-in codes and verification links from the site being signed into, sent in the last few minutes. Nothing else is read.",
  },
  {
    tier: "read_draft",
    label: "Read & draft",
    detail:
      "Also lists, searches and reads mail (hidden text removed, treated as untrusted) and saves drafts. Never sends.",
  },
  {
    tier: "full",
    label: "Full permissions",
    detail:
      "Also sends email. Every send stops first and shows you who, the subject and the message, until you approve it.",
  },
];

export const PRESETS: ReadonlyArray<readonly [SignInInbox["preset"], string]> = [
  ["gmail", "Gmail"],
  ["outlook", "Outlook"],
  ["fastmail", "Fastmail"],
  ["icloud", "iCloud"],
  ["custom", "Custom IMAP/SMTP"],
];

export function tierLabel(tier: SignInTierName): string {
  return TIERS.find((item) => item.tier === tier)?.label ?? tier;
}

export function accountLine(account: SignInAccount): { label: string; detail: string } {
  const source = account.source === "agent" ? "Agent-created" : "User-granted";
  const extras = [
    source,
    account.hasTotp ? "Two-factor" : "",
    account.profile === "default" ? "" : `${account.profile} profile`,
  ];
  return {
    label: `${account.host} · ${account.username}`,
    detail: extras.filter(Boolean).join(" · "),
  };
}

export function keychainLine(state: SignInState | null): {
  value: string;
  detail?: string;
  tone?: "ok" | "needs";
} {
  if (!state) return { value: "Checking…" };
  if (state.keychain.available) return { value: state.keychain.backend, tone: "ok" };
  return {
    value: "Not available",
    detail:
      "This computer has no system keychain Graft can use, so nothing is saved. Graft hands every sign-in to you.",
    tone: "needs",
  };
}

export function inboxStatus(inbox: SignInInbox): { value: string; tone?: "ok" | "needs" } {
  if (!inbox.lastCheck) return { value: "Not tested" };
  return inbox.lastCheck.ok
    ? { value: "Connected", tone: "ok" }
    : { value: "Not answering", tone: "needs" };
}

/** Sender lists as the user types them: commas, spaces or new lines. */
export function parseSenders(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}
