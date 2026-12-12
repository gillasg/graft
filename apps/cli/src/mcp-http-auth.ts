import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { readTokens, requestToken, verifyToken } from "./mcp-tokens.js";

// Auth, Host and Origin rules for `graft mcp --http` (Streamable HTTP). A request needs a bearer
// token: the shared secret in GRAFT_MCP_HTTP_TOKEN, or a per-client token from
// `graft mcp token create` (only its hash is stored). With no token configured at all the server
// may still run, but only on loopback and only for loopback Hosts: unauthenticated is never
// tunnel-shaped. A non-loopback bind (or a non-loopback allowed Host, which is how a tunnel
// hostname is admitted) without a token is refused at startup.

export type HttpAuthMode = "token" | "loopback-anon";

export interface HttpMcpConfig {
  port: number;
  bindHost: string;
  allowedHosts: Set<string>;
  allowedOrigins: Set<string>;
  envToken?: string;
  requireAuth: boolean;
  authMode: HttpAuthMode;
}

export interface HttpMcpConfigInput {
  port?: number | undefined;
  host?: string | undefined;
  allowedHosts?: string[] | undefined;
  allowedOrigins?: string[] | undefined;
  /** Test seam: where client tokens live (default: Graft's data directory). */
  tokensDirectory?: string | undefined;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.has(hostname.trim().toLowerCase());
}

/** The hostname part of a Host header or bare host value (`[::1]:4790` keeps its brackets off). */
export function hostnameOf(host: string | undefined): string {
  const value = String(host ?? "")
    .trim()
    .toLowerCase();
  if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
  return value.split(":")[0] ?? "";
}

function splitList(values: readonly string[] | undefined, env: string | undefined): string[] {
  const out = [...(values ?? [])];
  for (const part of String(env ?? "").split(",")) if (part.trim()) out.push(part.trim());
  return out;
}

function normalizedHosts(
  values: readonly string[] | undefined,
  env: string | undefined,
): Set<string> {
  const hosts = new Set<string>();
  for (const value of splitList(values, env)) {
    const host = hostnameOf(value);
    if (host) hosts.add(host);
  }
  return hosts;
}

function portOf(input: HttpMcpConfigInput): number {
  const port = input.port ?? 4790;
  if (!Number.isInteger(port) || port < 0 || port > 65_535)
    throw new Error(`Invalid MCP HTTP port: ${String(input.port)}`);
  return port;
}

function bindHostOf(input: HttpMcpConfigInput, env: NodeJS.ProcessEnv): string {
  const bindHost = (input.host ?? env.GRAFT_MCP_HOST ?? "127.0.0.1").trim();
  return bindHost || "127.0.0.1";
}

function allowedOriginsOf(
  values: readonly string[] | undefined,
  env: string | undefined,
): Set<string> {
  return new Set(splitList(values, env).map((origin) => origin.replace(/\/$/, "")));
}

/**
 * Resolves bind, token and allowlists. Throws when the requested shape would expose the server
 * without a token: binding off loopback, or admitting a non-loopback Host (a tunnel hostname).
 */
export async function resolveHttpMcpConfig(
  input: HttpMcpConfigInput = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<HttpMcpConfig> {
  const envToken = env.GRAFT_MCP_HTTP_TOKEN?.trim() || undefined;
  const storedCount = (await readTokens(input.tokensDirectory)).length;
  const requireAuth = envToken !== undefined || storedCount > 0;
  const config: HttpMcpConfig = {
    port: portOf(input),
    bindHost: bindHostOf(input, env),
    allowedHosts: normalizedHosts(input.allowedHosts, env.GRAFT_MCP_ALLOWED_HOSTS),
    allowedOrigins: allowedOriginsOf(input.allowedOrigins, env.GRAFT_MCP_ALLOWED_ORIGINS),
    ...(envToken ? { envToken } : {}),
    requireAuth,
    authMode: requireAuth ? "token" : "loopback-anon",
  };
  assertBindAllowed(config);
  return config;
}

function assertBindAllowed(config: HttpMcpConfig): void {
  if (config.requireAuth) return;
  const tokenHint =
    "set GRAFT_MCP_HTTP_TOKEN=<secret> or run `graft mcp token create --name <client>` first";
  if (!isLoopbackHost(config.bindHost) && config.bindHost !== "0.0.0.0" && config.bindHost !== "::")
    throw new Error(
      `Refusing to bind the MCP HTTP server to ${config.bindHost} without a token: ${tokenHint}.`,
    );
  if (config.bindHost === "0.0.0.0" || config.bindHost === "::")
    throw new Error(
      `Refusing to bind the MCP HTTP server to all interfaces without a token: ${tokenHint}.`,
    );
  const tunnelHost = [...config.allowedHosts].find((host) => !isLoopbackHost(host));
  if (tunnelHost)
    throw new Error(
      `Refusing the non-loopback Host ${tunnelHost} without a token: a tunnel would expose an ` +
        `unauthenticated server. ${tokenHint}, and never expose Graft without a token.`,
    );
}

/** Constant-time compare via fixed-length hashes, so neither length nor prefix leaks. */
export function tokenMatches(given: string, expected: string): boolean {
  const left = Buffer.from(createHash("sha256").update(given).digest("hex"), "hex");
  const right = Buffer.from(createHash("sha256").update(expected).digest("hex"), "hex");
  return timingSafeEqual(left, right);
}

export type TokenVerifier = (token: string) => Promise<string | undefined>;

/**
 * The client identity a request may act as, or undefined when its token is missing or wrong.
 * In loopback-anon mode (no token configured anywhere) the identity is fixed and tokenless
 * loopback requests pass; Host/origin checks elsewhere keep that mode off non-loopback shapes.
 */
export async function authenticate(
  config: HttpMcpConfig,
  headers: IncomingMessage["headers"],
  verify?: TokenVerifier,
  tokensDirectory?: string,
): Promise<string | undefined> {
  const token = requestToken(headers);
  if (verify) return token ? verify(token) : undefined;
  if (!config.requireAuth) return "loopback-anon";
  if (!token) return undefined;
  if (config.envToken && tokenMatches(token, config.envToken)) return "env-token";
  return verifyToken(token, tokensDirectory);
}

/** DNS-rebinding guard: a loopback Host, a configured tunnel Host, or the bind host itself. */
export function hostAllowed(config: HttpMcpConfig, headers: IncomingMessage["headers"]): boolean {
  const host = hostnameOf(headers.host);
  if (!host) return false;
  if (isLoopbackHost(host) || config.allowedHosts.has(host)) return true;
  const bind = hostnameOf(config.bindHost);
  return bind === host && bind !== "0.0.0.0" && bind !== "";
}

/**
 * Browser-origin guard (the spec's Origin validation): no Origin (a server-side connector or a
 * tunnel fetch) passes, as do loopback origins, same-origin pages, browser extensions and any
 * explicitly configured origin. Everything else is a cross-origin browser page: refuse it.
 */
export function originAllowed(config: HttpMcpConfig, headers: IncomingMessage["headers"]): boolean {
  const origin = headers.origin;
  if (!origin) return true;
  if (config.allowedOrigins.has(origin.replace(/\/$/, ""))) return true;
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isLoopbackHost(url.hostname) || url.host === String(headers.host ?? "");
}

/** CORS answers for a browser client whose Origin passed `originAllowed`; empty otherwise. */
export function corsHeaders(
  config: HttpMcpConfig,
  headers: IncomingMessage["headers"],
): Record<string, string> {
  const origin = headers.origin;
  if (!origin || !originAllowed(config, headers)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, mcp-session-id, mcp-protocol-version, x-graft-token",
    "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}
