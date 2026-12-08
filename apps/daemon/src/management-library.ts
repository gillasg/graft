import { homedir } from "node:os";
import { join } from "node:path";
import {
  countAbilityVersions,
  coverage,
  builtinSites,
  listAbilities,
  listRemixes,
  listSites,
  loadModel,
  readHealth,
  readSession,
  readSiteFacts,
  untestedWays,
  type RemixPattern,
  type SiteNote,
} from "@browserkit/site-mapper";
import { listRuns, listWorkflows, readWorkflow } from "@browserkit/tools/workflow-store";

// What the Automations and Sites pages show: workflows with their inputs and last run, mapped
// sites with recipes, health and the stored session. Read-only reads; actions live next door.

/** browserkit's data folder, where workflows and runs live (same rules as the bridge). */
export function browserkitDataDirectory(): string {
  const home = process.env.BROWSERKIT_HOME ?? process.env.BROWSER_USE_EXTENSION_HOME;
  if (home) return home;
  if (process.platform === "win32" && process.env.LOCALAPPDATA)
    return join(process.env.LOCALAPPDATA, "browserkit");
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "browserkit");
  const xdg = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(xdg, "browserkit");
}

export interface WorkflowInputCard {
  name: string;
  required: boolean;
  description?: string;
  default?: unknown;
}

export interface WorkflowCard {
  name: string;
  slug: string;
  steps: number;
  description?: string;
  updatedAt: string;
  inputs: WorkflowInputCard[];
  running: boolean;
  progress?: { step: number; total: number; id: string; action: string };
  lastRun: {
    state: "ok" | "failed" | "running" | "cancelled";
    at: string;
    error: string | null;
  } | null;
}

const running = new Set<string>();
let lastAction: { ok: boolean; at: string; message: string } | null = null;

export function markWorkflowRunning(name: string, value: boolean): void {
  if (value) running.add(name);
  else running.delete(name);
}

export function isWorkflowRunning(name: string): boolean {
  return running.has(name);
}

export function runningWorkflowCount(): number {
  return running.size;
}

const progress = new Map<string, { step: number; total: number; id: string; action: string }>();

export function markWorkflowProgress(
  name: string,
  value: { step: number; total: number; id: string; action: string },
): void {
  progress.set(name, value);
}

export function clearWorkflowProgress(name: string): void {
  progress.delete(name);
}

const recordingSites = new Set<string>();

export function markSiteRecording(site: string, value: boolean): void {
  if (value) recordingSites.add(site);
  else recordingSites.delete(site);
}

export function isSiteRecording(site: string): boolean {
  return recordingSites.has(site);
}

/** The last library action's outcome, carried in the snapshot so a page can show it. */
export function noteAction(ok: boolean, message: string): void {
  lastAction = { ok, at: new Date().toISOString(), message: message.slice(0, 2000) };
}

export function lastActionNote(): { ok: boolean; at: string; message: string } | null {
  return lastAction;
}

export async function workflowCards(): Promise<WorkflowCard[]> {
  const directory = browserkitDataDirectory();
  const workflows = await listWorkflows(directory).catch(() => []);
  const cards: WorkflowCard[] = [];
  for (const workflow of workflows.slice(0, 100)) {
    const [runs, definition] = await Promise.all([
      listRuns(directory, workflow.name).catch(() => []),
      readWorkflow(directory, workflow.name).catch(() => undefined),
    ]);
    const last = runs[0];
    const inputs = Object.entries(definition?.inputs ?? {}).map(([name, input]) => ({
      name,
      required: input.required === true,
      ...(input.description ? { description: input.description } : {}),
      ...(input.default === undefined ? {} : { default: input.default }),
    }));
    const current = progress.get(workflow.name);
    cards.push({
      name: workflow.name,
      slug: workflow.slug,
      steps: workflow.steps,
      ...(workflow.description ? { description: workflow.description } : {}),
      updatedAt: new Date(workflow.updatedAt).toISOString(),
      inputs,
      running: running.has(workflow.name),
      ...(current ? { progress: current } : {}),
      lastRun: last
        ? {
            state: last.status === "completed" ? "ok" : "failed",
            at: last.finishedAt,
            error: last.error ?? null,
          }
        : null,
    });
  }
  return cards;
}

export interface AbilityCard {
  name: string;
  site: string;
  description?: string;
  kind: "read" | "write";
  ways: string[];
  sources?: { runtime: "node" | "page"; code: string }[];
  inputs: { name: string; required: boolean; description?: string }[];
  stats?: { runs: number; failures: number; lastOkAt?: string; lastUsedAt?: string };
  /** Ways that changed since their tests last passed, by way kind. */
  untested?: string[];
  /** Earlier saves that can be restored. */
  versions?: { count: number; latestAt?: string };
  /** One line from the last idle check. */
  checkNote?: { ok: boolean; reason: string; detail: string; repairFailed?: boolean };
  updatedAt: string;
  running?: boolean;
}

export interface SiteCard {
  site: string;
  operations: number;
  updatedAt: string;
  health: string;
  session: boolean;
  sessionAccount: string | null;
  sessionSavedAt: string | null;
  abilities: AbilityCard[];
  notes: SiteNote[];
  recording: boolean;
  suggestions: string[];
}

const HEALTH_ORDER = ["broken", "signed-out", "drift", "challenged", "skipped", "ok"];

type SiteSummary = Awaited<ReturnType<typeof listSites>>[number];

/** Mapped sites, then the sites Graft has built-in abilities for (AI sites, X). */
async function allSites(): Promise<SiteSummary[]> {
  const sites = await listSites().catch(() => []);
  const known = new Set(sites.map((item) => item.site));
  const builtin = builtinSites()
    .filter((site) => !known.has(site))
    .map((site) => ({ site, operations: 0, updated: "", abilities: [] }));
  return [...sites, ...builtin];
}

export async function siteCards(): Promise<SiteCard[]> {
  const sites = await allSites();
  return Promise.all(sites.slice(0, 200).map((site) => siteCard(site)));
}

export async function abilityCards(): Promise<AbilityCard[]> {
  const sites = await allSites();
  return (
    await Promise.all(
      sites.slice(0, 200).map(async (item) => {
        const abilities = await listAbilities(item.site).catch(() => []);
        return Promise.all(abilities.map((ability) => toAbilityCard(item.site, ability)));
      }),
    )
  ).flat();
}

type ListedAbility = Awaited<ReturnType<typeof listAbilities>>[number];

async function toAbilityCard(site: string, ability: ListedAbility): Promise<AbilityCard> {
  const sources = scriptSources(ability);
  const versions: { count: number; latestAt?: string } = await countAbilityVersions(
    site,
    ability.name,
  ).catch(() => ({ count: 0 }));
  const untested = [...new Set(untestedWays(ability).map((way) => way.kind))];
  return {
    name: ability.name,
    site,
    ...(ability.description ? { description: ability.description } : {}),
    kind: ability.kind,
    ways: ability.ways.map((way) => way.kind),
    ...(sources.length ? { sources } : {}),
    inputs: abilityInputs(ability.inputs),
    ...(ability.stats ? { stats: listStats(ability.stats) } : {}),
    ...(untested.length ? { untested } : {}),
    ...(versions.count
      ? {
          versions: {
            count: versions.count,
            ...(versions.latestAt ? { latestAt: versions.latestAt } : {}),
          },
        }
      : {}),
    ...(() => {
      const note = ability.options.abilityCheck as
        | { at?: string; ok?: boolean; reason?: string; detail?: string; repairFailed?: boolean }
        | undefined;
      if (!note || note.ok || !note.detail) return {};
      return {
        checkNote: {
          ok: false,
          reason: String(note.reason ?? "unknown").slice(0, 40),
          detail: String(note.detail).slice(0, 200),
          ...(note.repairFailed ? { repairFailed: true } : {}),
        },
      };
    })(),
    updatedAt: ability.updatedAt,
  };
}

function scriptSources(ability: ListedAbility): NonNullable<AbilityCard["sources"]> {
  const sources: NonNullable<AbilityCard["sources"]> = [];
  for (const way of ability.ways) {
    if (way.kind !== "script" || !way.code) continue;
    sources.push({ runtime: way.runtime, code: way.code.slice(0, 8000) });
  }
  return sources;
}

function abilityInputs(schema: Record<string, unknown>): AbilityCard["inputs"] {
  const properties = (schema.properties ?? {}) as Record<string, { description?: string }>;
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  return Object.entries(properties).map(([name, spec]) => ({
    name,
    required: required.has(name),
    ...(spec?.description ? { description: spec.description } : {}),
  }));
}

async function siteCard(site: SiteSummary): Promise<SiteCard> {
  const [health, session, abilities, model, notes] = await Promise.all([
    readHealth(site.site).catch(() => undefined),
    readSession(site.site).catch(() => undefined),
    listAbilities(site.site).catch(() => []),
    loadModel(site.site).catch(() => undefined),
    readSiteFacts(site.site).catch(() => []),
  ]);
  const stored = session as
    { account?: unknown; savedAt?: unknown; updatedAt?: unknown } | undefined;
  return {
    site: site.site,
    operations: site.operations,
    updatedAt: site.updated,
    health: healthStateOf(health),
    session: session !== undefined,
    sessionAccount: typeof stored?.account === "string" ? stored.account : null,
    sessionSavedAt: sessionSavedAt(stored),
    abilities: await Promise.all(abilities.map((ability) => toAbilityCard(site.site, ability))),
    notes,
    recording: isSiteRecording(site.site),
    suggestions: suggestionsOf(model),
  };
}

function healthStateOf(health: Awaited<ReturnType<typeof readHealth>> | undefined): string {
  const statuses = (health?.results ?? []).map((result) => result.status);
  if (!statuses.length) return "unknown";
  return HEALTH_ORDER.find((state) => statuses.includes(state as never)) ?? "ok";
}

function sessionSavedAt(stored: { savedAt?: unknown; updatedAt?: unknown } | undefined) {
  if (typeof stored?.savedAt === "string") return stored.savedAt;
  return typeof stored?.updatedAt === "string" ? stored.updatedAt : null;
}

function suggestionsOf(model: Awaited<ReturnType<typeof loadModel>> | undefined): string[] {
  if (!model) return [];
  return coverage(model, [])
    .slice(0, 5)
    .map((item) => item.message);
}

export interface ProviderCard {
  id: string;
  name: string;
  host: string;
  signedIn: boolean;
  cookies: number;
  account: string | null;
  transport: string;
  lastTest: string | null;
}

let providerState: ProviderCard[] = [];

export function setProviderCards(cards: ProviderCard[]): void {
  providerState = cards;
}

export function providerCards(): ProviderCard[] {
  return providerState;
}

export function noteProviderTest(id: string, text: string): void {
  providerState = providerState.map((card) =>
    card.id === id ? { ...card, lastTest: text.slice(0, 500) } : card,
  );
}

/** The list's stats fields only: stored stats also keep per-way counts the strict DTO rejects. */
function listStats(stats: NonNullable<AbilityCard["stats"]>): NonNullable<AbilityCard["stats"]> {
  const { runs, failures, lastOkAt, lastUsedAt } = stats;
  return {
    runs,
    failures,
    ...(lastOkAt ? { lastOkAt } : {}),
    ...(lastUsedAt ? { lastUsedAt } : {}),
  };
}

/** Manage → Sites → Remixes: name, pattern and the abilities each one runs. */
export async function remixCards(): Promise<
  { name: string; pattern: RemixPattern; parts: string[]; schedule?: string }[]
> {
  const remixes = await listRemixes().catch(() => []);
  return remixes.slice(0, 100).map((remix) => ({
    name: remix.name,
    pattern: remix.pattern,
    parts: remix.parts.slice(0, 12).map((part) => `${part.site}/${part.ability}`),
    ...(remix.schedule ? { schedule: remix.schedule } : {}),
  }));
}
