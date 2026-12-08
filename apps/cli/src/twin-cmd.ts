import { execFileSync } from "node:child_process";
import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { registryRoot } from "@browserkit/site-mapper";
import { dataDirectory } from "./client.js";
import type { DaemonHost } from "./host.js";
import {
  TWIN_KIND,
  TWIN_VERSION,
  TwinError,
  parseBundle,
  readSealed,
  redactTwin,
  serializeBundle,
  twinAllowlist,
  twinDirectory,
  twinManifest,
  twinRoutine,
  writeSealed,
  type TwinBundle,
  type TwinManifest,
  type TwinRoutine,
} from "./shadow-twin.js";

// `graft twin export|import|sync|status`: keep a second machine (a VPS or an always-on box) ready
// to run this machine's routines when it is off. See shadow-twin.ts for what a bundle holds.

export interface TwinIo {
  dataRoot: string;
  source: string;
  now: () => Date;
  abilitySites: () => Promise<string[]>;
  readAbilities: (site: string) => Promise<Record<string, string>>;
  writeAbility: (site: string, file: string, body: string) => Promise<boolean>;
  listRoutines: () => Promise<unknown[]>;
  createRoutine: (routine: TwinRoutine) => Promise<void>;
  exportCookies: (domain: string, out: string) => Promise<{ count: number }>;
  exec: (command: string, args: string[]) => void;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

interface TwinState {
  activated: Record<string, string>;
}

const USAGE = `Usage: graft twin export --domains a.com,b.com [--all-domains] [--out <file>] [--no-cookies]
       graft twin import <file> [--activate] [--remove]
       graft twin sync <ssh-host> --domains a.com,b.com [--all-domains] [--remote-graft <cmd>]
       graft twin status [--json]`;

const HELP = `${USAGE}

Shadow Twin keeps a second Graft (a VPS, an Oracle box, any always-on machine) ready to run your
routines while this machine is off. export writes one bundle (mode 0600) with the site abilities
and cookies of the domains you name, plus your routine definitions. Passwords are never included,
and a wildcard such as * is refused: name each domain, or pass --all-domains for every site Graft
knows. import on the twin installs the abilities, seals the cookies under its data directory and,
with --activate, creates any routine it does not already run (importing twice adds nothing).
sync does export, scp and a remote import --activate --remove over SSH or Tailscale in one step.
status prints the last export and import: time, domains, routine count and cookie count only.`;

type Action = (args: Args, io: TwinIo) => Promise<number>;

const ACTIONS: Record<string, Action> = {
  export: exportAction,
  import: importAction,
  sync: syncAction,
  status: statusAction,
};

export async function runTwin(args: Args, io: TwinIo): Promise<number> {
  const action = ACTIONS[args.positional[0] ?? ""];
  if (!action) {
    io.stderr(USAGE + "\n");
    return 2;
  }
  try {
    return await action(switches({ ...args, positional: args.positional.slice(1) }), io);
  } catch (error) {
    const code = error instanceof TwinError ? error.code : "TWIN_FAILED";
    io.stderr(`${code}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

const SWITCHES = ["all-domains", "no-cookies", "activate", "remove", "json"];

/** The shared parser reads `--activate host` as a value; these flags never take one. */
function switches(args: Args): Args {
  const positional = [...args.positional];
  const flags = { ...args.flags };
  for (const name of SWITCHES) {
    const value = flags[name];
    if (typeof value === "string") positional.push(value);
    if (value !== undefined) flags[name] = true;
  }
  return { positional, flags };
}

export async function buildBundle(args: Args, io: TwinIo): Promise<TwinBundle> {
  const routines = (await io.listRoutines()).map(twinRoutine).filter((item) => item !== undefined);
  const known = [...(await io.abilitySites()), ...routines.flatMap((item) => item.sites)];
  const domains = twinAllowlist(listFlag(args, "domains"), has(args, "all-domains"), known);
  const abilities: TwinBundle["abilities"] = {};
  for (const site of (await io.abilitySites()).filter((item) => domains.includes(item))) {
    const files = await io.readAbilities(site);
    if (Object.keys(files).length) abilities[site] = files;
  }
  const cookies = has(args, "no-cookies") ? {} : await collectCookies(domains, io);
  return {
    kind: TWIN_KIND,
    version: TWIN_VERSION,
    createdAt: io.now().toISOString(),
    source: io.source,
    domains,
    abilities,
    routines,
    cookies,
  };
}

async function collectCookies(domains: string[], io: TwinIo): Promise<TwinBundle["cookies"]> {
  const folder = join(twinDirectory(io.dataRoot), "tmp");
  const cookies: TwinBundle["cookies"] = {};
  for (const domain of domains) {
    const out = join(folder, `${domain}.cookies.json`);
    await writeSealed(out, "");
    try {
      const { count } = await io.exportCookies(domain, out);
      if (count > 0) cookies[domain] = { count, data: await readSealed(out) };
    } finally {
      await rm(out, { force: true });
    }
  }
  return cookies;
}

async function exportAction(args: Args, io: TwinIo): Promise<number> {
  const bundle = await buildBundle(args, io);
  const out = flag(args, "out") ?? join(twinDirectory(io.dataRoot), "bundle.json");
  const text = serializeBundle(bundle);
  await writeSealed(out, text);
  const manifest = twinManifest(bundle, text);
  await writeSealed(join(twinDirectory(io.dataRoot), "last-export.json"), json(manifest));
  io.stdout(`Exported ${describe(manifest)} to ${out} (mode 0600).\n`);
  return 0;
}

async function importAction(args: Args, io: TwinIo): Promise<number> {
  const path = args.positional[0];
  if (!path) throw new TwinError("BAD_ARGS", "Usage: graft twin import <file> [--activate]");
  const text = await readSealed(path);
  const bundle = parseBundle(text);
  const written = await installAbilities(bundle, io);
  await installCookies(bundle, io);
  const created = has(args, "activate") ? await activateRoutines(bundle, io) : 0;
  const folder = twinDirectory(io.dataRoot);
  await writeSealed(join(folder, "routines.json"), json(bundle.routines));
  const manifest = { ...twinManifest(bundle, text), importedAt: io.now().toISOString() };
  await writeSealed(join(folder, "manifest.json"), json(manifest));
  if (has(args, "remove")) await rm(path, { force: true });
  io.stdout(
    redactTwin(
      `Imported ${describe(manifest)}; ${written} ability file(s) changed, ${created} routine(s) created.\n`,
      bundle,
    ),
  );
  return 0;
}

async function installAbilities(bundle: TwinBundle, io: TwinIo): Promise<number> {
  let written = 0;
  for (const [site, files] of Object.entries(bundle.abilities))
    for (const [file, body] of Object.entries(files))
      if (await io.writeAbility(site, file, body)) written += 1;
  return written;
}

async function installCookies(bundle: TwinBundle, io: TwinIo): Promise<void> {
  const folder = join(twinDirectory(io.dataRoot), "cookies");
  for (const [domain, item] of Object.entries(bundle.cookies))
    await writeSealed(join(folder, `${domain}.json`), item.data);
}

/** Creates each bundled routine this twin does not already run; a second import creates none. */
async function activateRoutines(bundle: TwinBundle, io: TwinIo): Promise<number> {
  const statePath = join(twinDirectory(io.dataRoot), "state.json");
  const state = await readState(statePath);
  const running = new Set(
    (await io.listRoutines()).map(twinRoutine).flatMap((item) => (item ? [item.key] : [])),
  );
  let created = 0;
  for (const routine of bundle.routines) {
    if (state.activated[routine.key] || running.has(routine.key)) continue;
    await io.createRoutine(routine);
    state.activated[routine.key] = io.now().toISOString();
    created += 1;
  }
  await writeSealed(statePath, json(state));
  return created;
}

async function readState(path: string): Promise<TwinState> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<TwinState>;
    return { activated: value.activated ?? {} };
  } catch {
    return { activated: {} };
  }
}

async function syncAction(args: Args, io: TwinIo): Promise<number> {
  const target = args.positional[0];
  if (!target || target.startsWith("-") || !/^[\w.@:-]+$/.test(target))
    throw new TwinError("BAD_ARGS", "Usage: graft twin sync <ssh-host> --domains a.com,b.com");
  const bundle = await buildBundle(args, io);
  const text = serializeBundle(bundle);
  const local = join(twinDirectory(io.dataRoot), "sync-bundle.json");
  await writeSealed(local, text);
  const remote = ".graft-twin-bundle.json";
  const graft = flag(args, "remote-graft") ?? "graft";
  try {
    io.exec("scp", ["-q", "-p", "--", local, `${target}:${remote}`]);
    io.exec("ssh", [target, "--", graft, "twin", "import", remote, "--activate", "--remove"]);
  } finally {
    await rm(local, { force: true });
  }
  const manifest = twinManifest(bundle, text);
  await writeSealed(join(twinDirectory(io.dataRoot), "last-export.json"), json(manifest));
  io.stdout(`Synced ${describe(manifest)} to ${target}.\n`);
  return 0;
}

async function statusAction(args: Args, io: TwinIo): Promise<number> {
  const folder = twinDirectory(io.dataRoot);
  const status = {
    lastExport: await readManifest(join(folder, "last-export.json")),
    lastImport: await readManifest(join(folder, "manifest.json")),
  };
  if (has(args, "json")) io.stdout(json(status));
  else {
    io.stdout(`Last export: ${status.lastExport ? describeAt(status.lastExport) : "never"}\n`);
    io.stdout(`Last import: ${status.lastImport ? describeAt(status.lastImport) : "never"}\n`);
  }
  return 0;
}

async function readManifest(path: string): Promise<TwinManifest | null> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as TwinManifest;
    return {
      createdAt: String(value.createdAt),
      source: String(value.source),
      domains: Array.isArray(value.domains) ? value.domains.map(String) : [],
      abilityCount: Number(value.abilityCount) || 0,
      routineCount: Number(value.routineCount) || 0,
      cookieCount: Number(value.cookieCount) || 0,
      cookieDomains: Number(value.cookieDomains) || 0,
      bundleSha256: String(value.bundleSha256),
      ...((value as { importedAt?: string }).importedAt
        ? { importedAt: String((value as { importedAt?: string }).importedAt) }
        : {}),
    };
  } catch {
    return null;
  }
}

function describe(manifest: TwinManifest): string {
  return `${manifest.domains.length} domain(s), ${manifest.abilityCount} ability file(s), ${manifest.routineCount} routine(s), ${manifest.cookieCount} cookie(s) [values redacted]`;
}

function describeAt(manifest: TwinManifest): string {
  return `${manifest.createdAt} from ${manifest.source}: ${describe(manifest)} (${manifest.domains.join(", ") || "no domains"})`;
}

function listFlag(args: Args, name: string): string[] {
  const value = flag(args, name);
  return value ? [value] : [];
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

const ABILITY_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The real machine: browserkit's site registry, the daemon's routine tool and the host. */
export function realTwinIo(host: DaemonHost): TwinIo {
  const sites = join(registryRoot(), "sites");
  return {
    dataRoot: dataDirectory(),
    source: hostname(),
    now: () => new Date(),
    abilitySites: async () => readdir(sites).catch(() => []),
    readAbilities: (site) => readAbilityFiles(join(sites, site, "abilities")),
    writeAbility: (site, file, body) =>
      writeAbilityFile(join(sites, site, "abilities"), file, body),
    listRoutines: async () => {
      const value = await routineTool(host, { action: "list" });
      return Array.isArray(value) ? value : [];
    },
    createRoutine: async (routine) => {
      await routineTool(host, {
        action: "create",
        title: routine.title,
        instruction: routine.instruction,
        ...(routine.schedule ? { schedule: routine.schedule } : {}),
        ...(routine.sites.length ? { sites: routine.sites } : {}),
      });
    },
    exportCookies: (domain, out) => host.exportCookiesToFile(domain, out),
    exec: (command, args) => void execFileSync(command, args, { stdio: "inherit" }),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  };
}

async function readAbilityFiles(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of await readdir(folder).catch(() => [] as string[]))
    if (ABILITY_FILE.test(name)) files[name] = await readFile(join(folder, name), "utf8");
  return files;
}

async function writeAbilityFile(folder: string, file: string, body: string): Promise<boolean> {
  const path = join(folder, file);
  if ((await readFile(path, "utf8").catch(() => undefined)) === body) return false;
  await mkdir(folder, { recursive: true });
  await writeFile(path, body);
  return true;
}

async function routineTool(host: DaemonHost, input: Record<string, unknown>): Promise<unknown> {
  const client = await host.connect();
  const reply = await client.tool({
    kind: "core.tool.call",
    tool: "routine",
    session: "cli",
    arguments: input,
  });
  const text = ((reply.content as { text?: string }[] | undefined) ?? [])
    .map((part) => part.text ?? "")
    .join("");
  if (reply.isError === true) throw new Error(text || "The routine tool failed.");
  return JSON.parse(text || "null") as unknown;
}

export function twinCommand(host: DaemonHost): Command {
  return {
    name: "twin",
    group: "Graft",
    summary: "Shadow Twin: sync abilities, routines and chosen cookies to an always-on machine",
    help: HELP,
    run: (args) => runTwin(args, realTwinIo(host)),
  };
}
