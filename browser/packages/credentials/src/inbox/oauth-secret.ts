import type { InboxRecord } from "./config.js";
import { refreshOAuthToken, type FetchLike, type OAuthTokens } from "./oauth.js";

// What the keychain holds for an OAuth inbox: one JSON value in the same entry an App Password
// would use. Nothing in here ever leaves this module except the fresh access token, to log in.

export interface OAuthSecret {
  kind: "oauth";
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  clientSecret?: string;
}

export type InboxLogin = { kind: "password"; password: string } | { kind: "oauth"; token: string };

const EARLY_MS = 60_000;

export function sealOAuth(tokens: OAuthTokens, clientSecret?: string): string {
  const secret: OAuthSecret = {
    kind: "oauth",
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
    expiresAt: tokens.expiresAt,
    ...(clientSecret ? { clientSecret } : {}),
  };
  return JSON.stringify(secret);
}

export function openOAuth(stored: string): OAuthSecret {
  try {
    const value = JSON.parse(stored) as Partial<OAuthSecret>;
    if (value?.kind === "oauth")
      return {
        kind: "oauth",
        accessToken: typeof value.accessToken === "string" ? value.accessToken : "",
        ...(typeof value.refreshToken === "string" ? { refreshToken: value.refreshToken } : {}),
        expiresAt: Number(value.expiresAt) || 0,
        ...(typeof value.clientSecret === "string" ? { clientSecret: value.clientSecret } : {}),
      };
  } catch {
    // Falls through: not an OAuth value.
  }
  throw new Error("INBOX_PASSWORD_MISSING: sign in to the inbox again");
}

/**
 * A usable access token: the stored one while it has over a minute left, else a refreshed one.
 * `persist` receives the new keychain value (the old refresh token kept if none came back).
 */
export async function freshAccessToken(
  record: InboxRecord,
  stored: string,
  persist: (value: string) => Promise<void>,
  fetcher?: FetchLike,
): Promise<string> {
  if (record.auth?.type !== "oauth") throw new Error("INBOX_NOT_OAUTH");
  const secret = openOAuth(stored);
  if (secret.accessToken && secret.expiresAt - Date.now() >= EARLY_MS) return secret.accessToken;
  if (!secret.refreshToken) throw new Error("OAUTH_REFRESH_MISSING: sign in to the inbox again");
  const tokens = await refreshOAuthToken({
    provider: record.auth.provider,
    client: {
      clientId: record.auth.clientId,
      ...(secret.clientSecret ? { clientSecret: secret.clientSecret } : {}),
    },
    refreshToken: secret.refreshToken,
    ...(record.auth.tokenEndpoint ? { tokenEndpoint: record.auth.tokenEndpoint } : {}),
    ...(fetcher ? { fetch: fetcher } : {}),
  });
  await persist(
    sealOAuth(
      { ...tokens, refreshToken: tokens.refreshToken ?? secret.refreshToken },
      secret.clientSecret,
    ),
  );
  return tokens.accessToken;
}
