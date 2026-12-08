import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Shadow Twin: a sealed bundle of what a second machine needs to keep a user's routines running
// while the main one is off: site abilities, routine definitions and the cookies of domains the
// user named. The bundle holds raw cookie values, so it is only ever written with mode 0600 and
// refused on read when anyone else can open it. The manifest and status carry counts only.

export const TWIN_KIND = "graft.shadow-twin";
export const TWIN_VERSION = 1;

export interface TwinRoutine {
  key: string;
  title: string;
  instruction: string;
  schedule: unknown;
  sites: string[];
}

export interface TwinBundle {
  kind: typeof TWIN_KIND;
  version: typeof TWIN_VERSION;
  createdAt: string;
  source: string;
  domains: string[];
  abilities: Record<string, Record<string, string>>;
  routines: TwinRoutine[];
  cookies: Record<string, { count: number; data: string }>;
}

export interface TwinManifest {
  createdAt: string;
  source: string;
  domains: string[];
  abilityCount: number;
  routineCount: number;
  cookieCount: number;
  cookieDomains: number;
  bundleSha256: string;
}

export class TwinError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** `https://www.shop.example/x` → `shop.example`; a wildcard or a non-host is refused. */
export function twinDomain(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (trimmed.includes("*"))
    throw new TwinError(
      "WILDCARD_REFUSED",
      `"${input}" is a wildcard. Name each domain, or pass --all-domains to sync every known site.`,
    );
  const host = /^[a-z]+:\/\//.test(trimmed) ? new URL(trimmed).hostname : trimmed.split("/")[0];
  const domain = (host ?? "").replace(/^\./, "").replace(/^www\./, "");
  if (!HOST.test(domain)) throw new TwinError("BAD_DOMAIN", `"${input}" is not a domain.`);
  return domain;
}

/** The allowlist: named domains, or every known site only when --all-domains says so. */
export function twinAllowlist(
  named: readonly string[],
  allDomains: boolean,
  known: readonly string[],
): string[] {
  const listed = named.flatMap((item) => item.split(",")).filter((item) => item.trim());
  if (allDomains && listed.length)
    throw new TwinError("BAD_ARGS", "Pass either --domains or --all-domains, not both.");
  const source = allDomains ? known : listed;
  if (!source.length)
    throw new TwinError(
      "NO_DOMAINS",
      "Name the domains to sync with --domains a.com,b.com (or --all-domains for every known site).",
    );
  const domains = new Set<string>();
  for (const item of source) {
    try {
      domains.add(twinDomain(item));
    } catch (error) {
      if (!allDomains) throw error;
    }
  }
  return [...domains].sort();
}

/** A stable key per routine, so importing the same bundle twice creates nothing new. */
export function routineKey(routine: Omit<TwinRoutine, "key">): string {
  const text = JSON.stringify([routine.title, routine.instruction, routine.schedule]);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function twinRoutine(value: unknown): TwinRoutine | undefined {
  const item = value as Partial<TwinRoutine> | null;
  if (!item || typeof item.instruction !== "string" || !item.instruction.trim()) return undefined;
  const routine = {
    title: typeof item.title === "string" ? item.title : item.instruction.slice(0, 60),
    instruction: item.instruction,
    schedule: item.schedule ?? null,
    sites: Array.isArray(item.sites) ? item.sites.map(String) : [],
  };
  return { key: routineKey(routine), ...routine };
}

export function abilityCount(bundle: Pick<TwinBundle, "abilities">): number {
  return Object.values(bundle.abilities).reduce((sum, files) => sum + Object.keys(files).length, 0);
}

export function twinManifest(bundle: TwinBundle, text: string): TwinManifest {
  const cookies = Object.values(bundle.cookies);
  return {
    createdAt: bundle.createdAt,
    source: bundle.source,
    domains: [...bundle.domains],
    abilityCount: abilityCount(bundle),
    routineCount: bundle.routines.length,
    cookieCount: cookies.reduce((sum, item) => sum + item.count, 0),
    cookieDomains: cookies.length,
    bundleSha256: createHash("sha256").update(text).digest("hex"),
  };
}

/** Writes `text` to `path` with mode 0600 through a 0600 temp file, so no wider copy ever exists. */
export async function writeSealed(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

/** Reads a sealed file; one that group or others can open is refused, not silently fixed. */
export async function readSealed(path: string): Promise<string> {
  const info = await stat(path).catch(() => undefined);
  if (!info) throw new TwinError("NOT_FOUND", `No bundle at ${path}.`);
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0)
    throw new TwinError(
      "UNSAFE_MODE",
      `${path} is readable by other users (mode ${(info.mode & 0o777).toString(8)}); run chmod 600 on it first.`,
    );
  return readFile(path, "utf8");
}

export function serializeBundle(bundle: TwinBundle): string {
  return JSON.stringify(bundle) + "\n";
}

export function parseBundle(text: string): TwinBundle {
  let value: Partial<TwinBundle>;
  try {
    value = JSON.parse(text) as Partial<TwinBundle>;
  } catch {
    throw new TwinError("BAD_BUNDLE", "The bundle is not valid JSON.");
  }
  if (value.kind !== TWIN_KIND || value.version !== TWIN_VERSION)
    throw new TwinError("BAD_BUNDLE", "Not a Graft Shadow Twin bundle (or a newer version).");
  const domains = (value.domains ?? []).map(twinDomain);
  const abilities = checkedAbilities(value.abilities ?? {});
  const cookies = value.cookies ?? {};
  for (const domain of Object.keys(cookies))
    if (!domains.includes(twinDomain(domain)))
      throw new TwinError("BAD_BUNDLE", `Cookies for ${domain} are outside the bundle allowlist.`);
  const routines = (value.routines ?? []).map(twinRoutine).filter((item) => item !== undefined);
  return { ...(value as TwinBundle), domains, abilities, routines, cookies };
}

function checkedAbilities(
  value: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  for (const [site, files] of Object.entries(value)) {
    twinDomain(site);
    for (const [name, body] of Object.entries(files))
      if (!FILE.test(name) || typeof body !== "string")
        throw new TwinError("BAD_BUNDLE", `Ability file "${site}/${name}" has an unsafe name.`);
  }
  return value;
}

/** Any secret-looking text in a line is cut before it reaches a log or the terminal. */
export function redactTwin(text: string, bundle?: Pick<TwinBundle, "cookies">): string {
  let out = text;
  for (const item of Object.values(bundle?.cookies ?? {}))
    for (const secret of cookieValues(item.data))
      if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  return out;
}

export function cookieValues(data: string): string[] {
  try {
    const parsed = JSON.parse(data) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : ((parsed as { cookies?: unknown[] }).cookies ?? []);
    return list
      .map((item) => (item as { value?: unknown }).value)
      .filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
}

export function twinDirectory(dataRoot: string): string {
  return join(dataRoot, "twin");
}
