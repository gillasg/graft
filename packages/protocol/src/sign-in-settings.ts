import { z } from "zod";

// Manage → Sign-in: Agent Accounts (accounts in the OS keychain) and the Agent Inbox.
// A password, App Password or TOTP secret only ever travels in a request, straight to the daemon,
// which seals it in the keychain. No answer ever carries one back.

const RequestIdSchema = z.string().uuid();
const Text = (max: number) => z.string().max(max);

export const SignInTierSchema = z.enum(["otp_verification", "read_draft", "full"]);
export const SignInPresetSchema = z.enum(["gmail", "outlook", "fastmail", "icloud", "custom"]);

export const SignInSettingsPayloadSchema = z
  .object({
    action: z.enum([
      "read",
      "grant",
      "remove",
      "inbox_connect",
      "inbox_test",
      "inbox_configure",
      "inbox_disconnect",
      "inbox_oauth_start",
      "inbox_oauth_finish",
    ]),
    profile: Text(80).optional(),
    host: Text(300).optional(),
    username: Text(300).optional(),
    password: Text(1000).optional(),
    totp: Text(500).optional(),
    address: Text(300).optional(),
    preset: SignInPresetSchema.optional(),
    imapHost: Text(300).optional(),
    imapPort: z.number().int().min(1).max(65535).optional(),
    smtpHost: Text(300).optional(),
    smtpPort: z.number().int().min(1).max(65535).optional(),
    tier: SignInTierSchema.optional(),
    allow: z.array(Text(300)).max(200).optional(),
    block: z.array(Text(300)).max(200).optional(),
    /** OAuth sign-in for the inbox: the provider, the user's own OAuth client, the pending flow. */
    provider: z.enum(["google", "microsoft"]).optional(),
    clientId: Text(500).optional(),
    clientSecret: Text(500).optional(),
    flowId: Text(100).optional(),
  })
  .strict();

export const SignInSettingsRequestSchema = z
  .object({
    kind: z.literal("command"),
    requestId: RequestIdSchema,
    operation: z.literal("settings.sign-in"),
    payload: SignInSettingsPayloadSchema,
  })
  .strict();

const AccountSchema = z
  .object({
    profile: Text(80),
    host: Text(300),
    username: Text(300),
    source: z.enum(["agent", "granted"]),
    hasTotp: z.boolean(),
    updatedAt: Text(40),
  })
  .strict();

const InboxSchema = z
  .object({
    address: Text(300),
    preset: SignInPresetSchema,
    tier: SignInTierSchema,
    allow: z.array(Text(300)).max(200),
    block: z.array(Text(300)).max(200),
    imapHost: Text(300),
    smtpHost: Text(300),
    auth: z.enum(["password", "oauth"]).optional(),
    lastCheck: z
      .object({ ok: z.boolean(), at: Text(40), detail: Text(300).optional() })
      .strict()
      .optional(),
  })
  .strict();

export const SignInSettingsResultSchema = z
  .object({
    kind: z.literal("settings.sign-in"),
    keychain: z
      .object({ available: z.boolean(), backend: Text(80), detail: Text(300).optional() })
      .strict(),
    accounts: z.array(AccountSchema).max(500),
    inboxes: z.array(InboxSchema).max(20),
    /** A started OAuth sign-in: the page opens `authUrl`, then sends inbox_oauth_finish. */
    oauth: z
      .object({ flowId: Text(100), authUrl: Text(4000) })
      .strict()
      .optional(),
    /** What went wrong with the last change, in words the page can show. */
    error: Text(300).optional(),
  })
  .strict();

export type SignInSettingsPayload = z.infer<typeof SignInSettingsPayloadSchema>;
export type SignInSettingsResult = z.infer<typeof SignInSettingsResultSchema>;
export type SignInAccountDto = z.infer<typeof AccountSchema>;
export type SignInInboxDto = z.infer<typeof InboxSchema>;
export type SignInTier = z.infer<typeof SignInTierSchema>;
