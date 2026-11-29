import type { InboxTier } from "./config.js";

// The three Agent Inbox permissions, enforced here in the daemon for every caller (Graft's own
// agent, the command line, outside MCP sessions): a prompt can never widen them.
//
// 1. otp_verification (the default): only a one-time code or verification link from the site
//    being signed into, sent in the last few minutes. No listing, searching, reading or writing.
// 2. read_draft: also list, search and read (always through the injection shield) and save drafts.
// 3. full: also send, on its own with no per-message prompt (the user chose this tier).

export type InboxAction =
  "wait_code" | "wait_link" | "list" | "search" | "read" | "watch" | "draft" | "send";

const ALLOWED: Record<InboxTier, readonly InboxAction[]> = {
  otp_verification: ["wait_code", "wait_link"],
  read_draft: ["wait_code", "wait_link", "list", "search", "read", "watch", "draft"],
  full: ["wait_code", "wait_link", "list", "search", "read", "watch", "draft", "send"],
};

export const TIER_LABELS: Record<InboxTier, string> = {
  otp_verification: "OTP & verification",
  read_draft: "Read & draft",
  full: "Full permissions",
};

export const INBOX_PERMISSION = "INBOX_PERMISSION";

export class InboxPermissionError extends Error {
  readonly code = INBOX_PERMISSION;
  constructor(action: InboxAction, tier: InboxTier) {
    const needs = action === "send" ? "Full permissions" : "Read & draft";
    super(
      `${INBOX_PERMISSION}: this inbox is set to ${TIER_LABELS[tier]}, which does not allow ${action.replace("_", " ")}. ` +
        `The user can change it to ${needs} in Manage → Sign-in.`,
    );
  }
}

export function permits(tier: InboxTier, action: InboxAction): boolean {
  return ALLOWED[tier].includes(action);
}

export function assertPermitted(tier: InboxTier, action: InboxAction): void {
  if (!permits(tier, action)) throw new InboxPermissionError(action, tier);
}

/** Every send is irreversible: once it leaves the outbox it cannot be taken back. */
export const SEND_EFFECT = "irreversible" as const;
