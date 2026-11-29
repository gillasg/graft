import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

// OAuth 2.0 sign-in for the Agent Inbox (Google and Microsoft): PKCE, a one-shot loopback
// callback on 127.0.0.1, the code exchange and token refresh. Node alone, no dependency. The
// tokens it returns go straight into the OS keychain and are never shown or logged.

export type OAuthProvider = "google" | "microsoft";

export interface OAuthProviderInfo {
  authEndpoint: string;
  tokenEndpoint: string;
  scope: string;
  extra: Record<string, string>;
}

export const OAUTH_PROVIDERS: Record<OAuthProvider, OAuthProviderInfo> = {
  google: {
    authEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    scope: "https://mail.google.com/",
    extra: { access_type: "offline", prompt: "consent" },
  },
  microsoft: {
    authEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope:
      "offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
    extra: {},
  },
};

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === "google" || value === "microsoft";
}

export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class OAuthError extends Error {}

/** The client ID (and secret) from a Google Cloud `client_secret_*.json` download. */
export function parseGoogleClientJson(raw: string): OAuthClient {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new OAuthError("INVALID_CLIENT_FILE: not JSON");
  }
  const root = value as Record<string, { client_id?: unknown; client_secret?: unknown }>;
  const entry = root?.installed ?? root?.web;
  if (!entry || typeof entry.client_id !== "string" || !entry.client_id)
    throw new OAuthError("INVALID_CLIENT_FILE: no installed or web client_id");
  return {
    clientId: entry.client_id,
    ...(typeof entry.client_secret === "string" && entry.client_secret
      ? { clientSecret: entry.client_secret }
      : {}),
  };
}

const base64url = (bytes: Buffer): string => bytes.toString("base64url");

export function createPkcePair(): { verifier: string; challenge: string; method: "S256" } {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, method: "S256" };
}

export function createState(): string {
  return base64url(randomBytes(24));
}

export function buildAuthUrl(input: {
  provider: OAuthProvider;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  loginHint?: string;
}): string {
  const info = OAUTH_PROVIDERS[input.provider];
  const url = new URL(info.authEndpoint);
  const params: Record<string, string> = {
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: info.scope,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    ...info.extra,
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** The code from a pasted redirect URL (state checked) or a bare code. */
export function extractCodeFromRedirect(input: string, expectedState: string): string {
  const text = input.trim();
  if (!text) throw new OAuthError("OAUTH_NO_CODE");
  if (!/^https?:\/\//i.test(text) && !text.includes("code=")) return text;
  const query = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  const params = new URLSearchParams(query.split("#")[0]);
  const error = params.get("error");
  if (error) throw new OAuthError(`OAUTH_DENIED: ${error.slice(0, 80)}`);
  if (params.get("state") !== expectedState) throw new OAuthError("OAUTH_STATE_MISMATCH");
  const code = params.get("code");
  if (!code) throw new OAuthError("OAUTH_NO_CODE");
  return code;
}

async function tokenRequest(
  endpoint: string,
  body: Record<string, string>,
  fetcher: FetchLike,
): Promise<{ access_token?: unknown; refresh_token?: unknown; expires_in?: unknown }> {
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof json.access_token !== "string") {
    // Only the provider's error code: never the request, which carries the secret.
    const code = typeof json.error === "string" ? json.error.slice(0, 60) : String(response.status);
    throw new OAuthError(`OAUTH_TOKEN_FAILED: ${code}`);
  }
  return json;
}

function toTokens(
  json: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown },
  now: number,
): OAuthTokens {
  const seconds = Number(json.expires_in);
  return {
    accessToken: String(json.access_token),
    ...(typeof json.refresh_token === "string" ? { refreshToken: json.refresh_token } : {}),
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000,
  };
}

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

export async function exchangeOAuthCode(input: {
  provider: OAuthProvider;
  client: OAuthClient;
  code: string;
  verifier: string;
  redirectUri: string;
  tokenEndpoint?: string;
  fetch?: FetchLike;
}): Promise<OAuthTokens> {
  const json = await tokenRequest(
    input.tokenEndpoint ?? OAUTH_PROVIDERS[input.provider].tokenEndpoint,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
      client_id: input.client.clientId,
      ...(input.client.clientSecret ? { client_secret: input.client.clientSecret } : {}),
    },
    input.fetch ?? defaultFetch,
  );
  return toTokens(json, Date.now());
}

export async function refreshOAuthToken(input: {
  provider: OAuthProvider;
  client: OAuthClient;
  refreshToken: string;
  tokenEndpoint?: string;
  fetch?: FetchLike;
}): Promise<OAuthTokens> {
  const json = await tokenRequest(
    input.tokenEndpoint ?? OAUTH_PROVIDERS[input.provider].tokenEndpoint,
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.client.clientId,
      ...(input.client.clientSecret ? { client_secret: input.client.clientSecret } : {}),
    },
    input.fetch ?? defaultFetch,
  );
  return toTokens(json, Date.now());
}

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>Graft</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#000;color:#e8e8e8;
font:15px system-ui,sans-serif}p{opacity:.7}</style>
<div><h1 style="font-weight:600;font-size:20px">Signed in</h1><p>You can close this tab.</p></div>`;

export interface LoopbackCallback {
  redirectUri: string;
  waitForCode(timeoutMs?: number): Promise<string>;
  close(): void;
}

/** A one-shot callback server on 127.0.0.1 at a free port; only the matching `state` counts. */
export async function startLoopbackCallback(
  expectedState: string,
  options: { port?: number } = {},
): Promise<LoopbackCallback> {
  let settle: { resolve(code: string): void; reject(error: Error): void } | undefined;
  let outcome: { code?: string; error?: Error } | undefined;
  const finish = (result: { code?: string; error?: Error }): void => {
    outcome ??= result;
    if (outcome.code) settle?.resolve(outcome.code);
    else if (outcome.error) settle?.reject(outcome.error);
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (!url.searchParams.has("code") && !url.searchParams.has("error")) {
      response.writeHead(404).end();
      return;
    }
    try {
      finish({ code: extractCodeFromRedirect(url.search, expectedState) });
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(DONE_PAGE);
    } catch (error) {
      if (!(error instanceof OAuthError && error.message === "OAUTH_STATE_MISMATCH"))
        finish({ error: error as Error });
      response.writeHead(400, { "content-type": "text/plain" }).end("Sign-in did not finish.");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const port = (server.address() as { port: number }).port;
  const close = (): void => {
    server.close();
    server.closeAllConnections?.();
  };
  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    close,
    waitForCode: (timeoutMs = 300_000) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OAuthError("OAUTH_TIMEOUT")), timeoutMs);
        settle = {
          resolve: (code) => (clearTimeout(timer), resolve(code)),
          reject: (error) => (clearTimeout(timer), reject(error)),
        };
        if (outcome) finish(outcome);
      }),
  };
}
