// Per-launch and per-profile proxy routing for the managed Chrome profile. `--proxy-server`
// covers one proxy for every site; domain rules compile to a small PAC file instead, so only the
// listed sites take the proxy and everything else stays direct. SOCKS5 resolves hostnames at the
// proxy (remote DNS), which is what a geo-routed residential proxy needs.
//
// Nothing here talks to Chrome: it validates, compiles and reports arguments, so it is unit-tested
// without a browser.
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export type ProxyScheme = "http" | "https" | "socks4" | "socks5";

export interface ProxyServer {
  scheme: ProxyScheme;
  host: string;
  port: number;
}

export interface ProxyRule {
  /** `*.gov.in`, `gov.in`, `portal.example.org`: host or host-suffix. */
  pattern: string;
  server: string;
}

export interface ProxyConfig {
  /** One proxy for every site (--proxy-server). */
  server?: string;
  /** An existing PAC file or data: URL (--proxy-pac-url). */
  pacUrl?: string;
  /** Domain rules compiled into a local PAC file; they win over `server`. */
  rules?: string[];
}

export interface ProxyPlan {
  args: string[];
  /** The PAC source to write, when rules compiled. */
  pac?: string;
  /** Where the PAC belongs (a file: URL is passed to Chrome). */
  pacPath?: string;
}

const PAC_FILE = "proxy.pac";
const CONFIG_FILE = "proxy.json";
const HOST = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;
const IPV6 = /^\[[0-9a-f:.]+\]$/i;
const PATTERN = /^(\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
const DEFAULT_PORT: Record<ProxyScheme, number> = {
  http: 80,
  https: 443,
  socks4: 1080,
  socks5: 1080,
};

const PROXY_ADDRESS = /^([a-z0-9]+):\/\/(\[[0-9a-f:.]+\]|[^/:?#\s]+)(?::(\d{1,5}))?\/?$/i;

function normalizeScheme(raw: string): ProxyScheme {
  const scheme = raw.toLowerCase() === "socks5h" ? "socks5" : raw.toLowerCase();
  if (!["http", "https", "socks4", "socks5"].includes(scheme))
    throw new Error(`INVALID_INPUT: ${scheme} is not a proxy scheme (http, https, socks4, socks5)`);
  return scheme as ProxyScheme;
}

function normalizeHost(raw: string): string {
  if (!IPV6.test(raw) && !HOST.test(raw))
    throw new Error(`INVALID_INPUT: ${raw} is not a proxy host`);
  return raw.toLowerCase();
}

function proxyPort(raw: string | undefined, scheme: ProxyScheme): number {
  const port = raw === undefined ? DEFAULT_PORT[scheme] : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error(`INVALID_INPUT: ${String(raw)} is not a proxy port`);
  return port;
}

/** A proxy address as Chrome takes it, with `socks5h` treated as remote-DNS `socks5`. */
export function parseProxyServer(raw: string): ProxyServer {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("INVALID_INPUT: a proxy address is empty");
  if (text.includes("@"))
    throw new Error(
      "INVALID_INPUT: Chrome's proxy flag does not take a username or password; use a local proxy that holds them",
    );
  const match = PROXY_ADDRESS.exec(text);
  if (!match) throw new Error(`INVALID_INPUT: ${text} is not scheme://host:port`);
  const scheme = normalizeScheme(match[1] as string);
  return {
    scheme,
    host: normalizeHost(match[2] as string),
    port: proxyPort(match[3], scheme),
  };
}

/** The normalized address Chrome's flag takes. */
export function proxyServerAddress(raw: string): string {
  const parsed = parseProxyServer(raw);
  return `${parsed.scheme}://${parsed.host}:${parsed.port}`;
}

/** `*.gov.in=socks5://127.0.0.1:1080` as a rule with its address normalized. */
export function parseProxyRule(raw: string): ProxyRule {
  const text = String(raw ?? "").trim();
  const at = text.indexOf("=");
  if (at <= 0)
    throw new Error(`INVALID_INPUT: proxy rule ${text || "(empty)"} needs pattern=proxy`);
  const pattern = text.slice(0, at).trim().toLowerCase();
  if (!PATTERN.test(pattern))
    throw new Error(`INVALID_INPUT: ${pattern} is not a host or *.host-suffix pattern`);
  return { pattern, server: proxyServerAddress(text.slice(at + 1)) };
}

/** The PAC directive a proxy address becomes: SOCKS5 keeps remote DNS. */
export function pacDirective(raw: string): string {
  const parsed = parseProxyServer(raw);
  const where = `${parsed.host}:${parsed.port}`;
  if (parsed.scheme === "socks5") return `SOCKS5 ${where}`;
  if (parsed.scheme === "socks4") return `SOCKS4 ${where}`;
  return `PROXY ${where}`;
}

/** True when a host matches a rule pattern (a bare domain also matches its subdomains). */
export function proxyRuleMatches(pattern: string, host: string): boolean {
  const clean = host.toLowerCase();
  const wanted = pattern.toLowerCase();
  if (wanted.startsWith("*.")) {
    const base = wanted.slice(2);
    return clean === base || clean.endsWith(`.${base}`);
  }
  return clean === wanted || clean.endsWith(`.${wanted}`);
}

/**
 * A PAC file that routes the listed hosts through their proxy and everything else direct or
 * through the fallback. Hosts are embedded as JSON strings, never raw, so a pattern cannot
 * become code.
 */
export function compilePac(config: ProxyConfig): string {
  const rules = (config.rules ?? []).map(parseProxyRule);
  const fallback = config.server ? pacDirective(config.server) : "DIRECT";
  const lines = rules.map(
    (rule) =>
      `  if (shExpMatch(host, ${JSON.stringify(rule.pattern)}) || host === ${JSON.stringify(
        rule.pattern.replace(/^\*\./, ""),
      )}) return ${JSON.stringify(pacDirective(rule.server))};`,
  );
  return [
    "// Graft managed profile: per-domain proxy routing compiled from proxy rules.",
    "// SOCKS5 directives resolve hostnames at the proxy (remote DNS).",
    "function FindProxyForURL(url, host) {",
    '  host = String(host || "").toLowerCase();',
    ...lines,
    `  return ${JSON.stringify(fallback)};`,
    "}",
    "",
  ].join("\n");
}

/** Where the profile keeps its compiled PAC and its saved proxy settings. */
export function proxyPacPath(directory: string): string {
  return join(directory, PAC_FILE);
}

export function proxyConfigPath(directory: string): string {
  return join(directory, CONFIG_FILE);
}

/**
 * The Chrome arguments and, when rules compiled, the PAC source and path. A configured PAC URL
 * wins; otherwise rules compile; otherwise one --proxy-server.
 */
export function proxyPlan(directory: string, config: ProxyConfig | undefined): ProxyPlan {
  if (!config) return { args: [] };
  if (config.pacUrl) {
    return { args: [`--proxy-pac-url=${config.pacUrl}`] };
  }
  if (config.rules?.length) {
    const pacPath = proxyPacPath(directory);
    return {
      args: [`--proxy-pac-url=${pathToFileURL(pacPath).href}`],
      pac: compilePac(config),
      pacPath,
    };
  }
  if (config.server) return { args: [`--proxy-server=${proxyServerAddress(config.server)}`] };
  return { args: [] };
}

/** Writes the compiled PAC when the plan has one; returns the Chrome arguments. */
export async function prepareProxy(
  directory: string,
  config: ProxyConfig | undefined,
): Promise<string[]> {
  const plan = proxyPlan(directory, config);
  if (plan.pac && plan.pacPath) await writeFile(plan.pacPath, plan.pac, "utf8");
  return plan.args;
}

/** The saved proxy settings for a profile, validated; undefined when none are saved. */
export async function readProxyConfig(directory: string): Promise<ProxyConfig | undefined> {
  let text: string;
  try {
    text = await readFile(proxyConfigPath(directory), "utf8");
  } catch {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`INVALID_INPUT: ${proxyConfigPath(directory)} is not JSON`);
  }
  return validateProxyConfig(raw);
}

function validateServer(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("INVALID_INPUT: proxy server must be text");
  return proxyServerAddress(value);
}

function validatePacUrl(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^(file|https?|data):/i.test(value))
    throw new Error("INVALID_INPUT: proxy pacUrl must be a file:, http(s): or data: URL");
  return value;
}

function validateRules(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  const rules = Array.isArray(value) ? value : [value];
  return rules.map((rule) => {
    if (typeof rule !== "string")
      throw new Error("INVALID_INPUT: each proxy rule must be pattern=proxy text");
    const parsed = parseProxyRule(rule);
    return `${parsed.pattern}=${parsed.server}`;
  });
}

/** A saved or supplied config, with every address normalized and every rule checked. */
export function validateProxyConfig(raw: unknown): ProxyConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("INVALID_INPUT: proxy settings must be an object");
  const value = raw as Record<string, unknown>;
  const config: ProxyConfig = {};
  const server = validateServer(value.server);
  if (server) config.server = server;
  const pacUrl = validatePacUrl(value.pacUrl);
  if (pacUrl) config.pacUrl = pacUrl;
  const rules = validateRules(value.rules);
  if (rules) config.rules = rules;
  if (!config.server && !config.pacUrl && !config.rules?.length)
    throw new Error("INVALID_INPUT: proxy settings need a server, a pacUrl or rules");
  return config;
}

/** Saves a profile's proxy settings so every later launch uses them. */
export async function saveProxyConfig(
  directory: string,
  config: ProxyConfig,
): Promise<ProxyConfig> {
  const clean = validateProxyConfig(config);
  await writeFile(proxyConfigPath(directory), JSON.stringify(clean, null, 2), "utf8");
  return clean;
}

/** Removes the saved settings; the next launch goes direct unless flags say otherwise. */
export async function clearProxyConfig(directory: string): Promise<void> {
  await rm(proxyConfigPath(directory), { force: true });
}

/** Proxy settings from launch flags, merged over a profile's saved settings. */
export function proxyConfigFromFlags(flags: {
  server?: string | undefined;
  pacUrl?: string | undefined;
  rules?: string[] | undefined;
}): ProxyConfig | undefined {
  const config: ProxyConfig = {};
  if (flags.server) config.server = proxyServerAddress(flags.server);
  if (flags.pacUrl) config.pacUrl = flags.pacUrl;
  if (flags.rules?.length)
    config.rules = flags.rules.map((rule) => {
      const parsed = parseProxyRule(rule);
      return `${parsed.pattern}=${parsed.server}`;
    });
  return config.server || config.pacUrl || config.rules?.length ? config : undefined;
}
