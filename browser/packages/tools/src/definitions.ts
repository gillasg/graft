import { readFile } from "node:fs/promises";
import { assertSiteAllowed } from "./web-gate.js";
import { classifyError, describeError, isErrorCode, type ErrorCode } from "@browserkit/protocol";
import { resolve } from "node:path";
import { checkSites, crawl, findList, mapSite, scrape, search, type Format } from "browser-crawl";
import {
  checkCaptures,
  code as readSiteCode,
  buildAbility,
  errorKind,
  explore,
  importCaptures,
  isSiteToolAction,
  listAbilities,
  listSites,
  loadModel,
  loadCurrentModel,
  describeCatalogOperation,
  filledDefaults,
  healingCall,
  learnBlocked,
  paramRequired,
  visibleParams,
  rebuild,
  runSiteToolAction,
  siteMapper,
  operationEffect,
  siteName,
  SITE_TOOL_ACTIONS,
  watch,
  applyRestrictionOverrides,
  parseRestrictionOverrides,
  appendRestrictionNotices,
  withRestrictionNotices,
} from "@browserkit/site-mapper";
import { siteRestrictionParameters } from "./restriction-parameters.js";

// The crawl and site_mapper tools as data. Every host (browserkit's bridge/MCP/CLI and Graft)
// builds its own exposure from this file: same actions, same parameters, same handlers. A host
// chooses an allow-list of actions and may wrap the result (workspace files, bounded text).

// What every agent host exposes, so browserkit's MCP and Graft's tools offer the same actions.
// Add or drop an action here, never in a host.
export const AGENT_CRAWL_ACTIONS = ["scrape", "crawl", "map", "search", "find", "check"] as const;
export const AGENT_SITE_MAPPER_ACTIONS = [
  "sites",
  "code",
  "operations",
  "call",
  "watch",
  "learn",
  "import",
  "explore",
  "build",
  ...SITE_TOOL_ACTIONS,
] as const;

export interface JsonObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties: false;
}

export interface AgentToolAction {
  name: string;
  /** Parameter names this action reads. Used to build a host's filtered schema. */
  params: readonly string[];
}

export interface AgentToolContext {
  /** Files and exports are relative to this folder when the host has one. */
  workspace?: string;
  /** find, explore, edit, name and describe need a model; the host supplies its own. */
  model?: () => Promise<unknown>;
  /** The caller gave up (a chat Stop or its time budget): long work must stop and clean up. */
  signal?: AbortSignal;
}

export interface AgentToolDefinition<Input extends Record<string, unknown>> {
  name: string;
  description: string;
  actions: readonly AgentToolAction[];
  parameters: JsonObjectSchema;
  run(input: Input, context: AgentToolContext): Promise<unknown>;
}

const FORMATS: Format[] = [
  "markdown",
  "fitMarkdown",
  "text",
  "links",
  "metadata",
  "tables",
  "pageData",
  "product",
];

export const CRAWL_TOOL_ACTIONS = ["scrape", "crawl", "map", "search", "find", "check"] as const;
export type CrawlToolInput = {
  action: (typeof CRAWL_TOOL_ACTIONS)[number];
  columns?: Record<string, string>;
  criteria?: string;
  url?: string;
  urls?: string[];
  file?: string;
  query?: string;
  limit?: number;
  maxDepth?: number;
  include?: string[];
  exclude?: string[];
  formats?: Format[];
  render?: "auto" | "static" | "browser";
  via?: "auto" | "http";
  paths?: string[];
  expect?: string;
  /** Also open each site and report typed readiness (ready, empty, loading, login, challenge, not-found, error). */
  readiness?: boolean;
  /** For search: auto (default), web (keyless providers) or google (the user's browser). */
  engine?: "auto" | "web" | "google";
  /** Chrome profile to render in when more than one is connected (a name from `graft browsers`). */
  browser?: string;
  api?: { site: string; operation: string; params?: Record<string, unknown>; maxItems?: number };
};

const strings = { type: "array", items: { type: "string" }, maxItems: 20 };
const crawlParameters: JsonObjectSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...CRAWL_TOOL_ACTIONS] },
    columns: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "For find: column name -> what to fill in.",
    },
    criteria: { type: "string", maxLength: 1000, description: "For find: what every row must be." },
    url: { type: "string", maxLength: 2000 },
    urls: {
      type: "array",
      items: { type: "string", maxLength: 2000 },
      maxItems: 5000,
      description: "For check: hosts or URLs.",
    },
    file: {
      type: "string",
      maxLength: 500,
      description: "For check: a workspace file listing hosts or URLs.",
    },
    query: {
      type: "string",
      maxLength: 500,
      description: "Search terms, or what to look for: ranks pages and keeps relevant parts.",
    },
    limit: { type: "integer", minimum: 1, maximum: 1000 },
    maxDepth: { type: "integer", minimum: 0, maximum: 20 },
    include: { ...strings, description: "Only URLs matching these patterns." },
    exclude: { ...strings, description: "Never these URL patterns." },
    formats: {
      type: "array",
      items: { type: "string", enum: FORMATS },
      maxItems: 8,
    },
    render: { type: "string", enum: ["auto", "static", "browser"] },
    via: {
      type: "string",
      enum: ["auto", "http"],
      description: "For check: http never starts Chrome.",
    },
    paths: {
      type: "array",
      items: { type: "string", maxLength: 500 },
      maxItems: 20,
      description: 'For check: paths to probe on every host, e.g. ["/api/x"].',
    },
    expect: {
      type: "string",
      maxLength: 60,
      description:
        "For check: what those paths should answer (json, html, m3u8, xml, text or a content type); the body's real shape is checked.",
    },
    engine: {
      type: "string",
      enum: ["auto", "web", "google"],
      description:
        "For search: auto picks Google in the user's browser for local, live and personal queries (near me, prices, scores, today, my ...) and fast keyless web search for the rest; web or google forces one.",
    },
    browser: {
      type: "string",
      maxLength: 80,
      description: "Chrome profile name (graft browsers) to render pages in.",
    },
    readiness: {
      type: "boolean",
      description:
        "For check: open each site and report typed readiness (ready, empty, loading, login, challenge, not-found, error) with evidence.",
    },
    api: {
      type: "object",
      description: "For crawl: read a mapped site operation instead of crawling pages.",
      properties: {
        site: { type: "string" },
        operation: { type: "string" },
        params: { type: "object" },
        maxItems: { type: "integer", minimum: 1 },
      },
      required: ["site", "operation"],
    },
  },
  required: ["action"],
  additionalProperties: false,
};

export const crawlTool: AgentToolDefinition<CrawlToolInput> = {
  name: "crawl",
  description:
    "Read web pages as Markdown and data: scrape a URL, crawl a site or section, map a site's URLs, check which of many sites load, or search the web (keyless search providers, or Google in the user's browser for local, live and personal queries). Uses plain HTTP first and the user's browser (with their logins) when needed.",
  actions: [
    { name: "scrape", params: ["url", "query", "formats", "render", "browser"] },
    {
      name: "crawl",
      params: [
        "url",
        "query",
        "limit",
        "maxDepth",
        "include",
        "exclude",
        "formats",
        "render",
        "browser",
        "api",
      ],
    },
    { name: "map", params: ["url", "query", "limit"] },
    { name: "search", params: ["query", "limit"] },
    { name: "find", params: ["query", "criteria", "columns", "limit"] },
    { name: "check", params: ["urls", "file", "limit", "via", "paths", "expect", "readiness"] },
  ],
  parameters: crawlParameters,
  run: (input, context) => withNamedErrors(() => runCrawl(input, context)),
};

async function runCrawl(input: CrawlToolInput, context: AgentToolContext): Promise<unknown> {
  const formats =
    input.formats ?? (input.query ? ["fitMarkdown", "metadata"] : ["markdown", "metadata"]);
  const render = input.render ?? "auto";
  const browser = input.browser ? { browser: input.browser } : {};
  if (input.action === "check") {
    const urls = [...(input.urls ?? []), ...(await urlsFromFile(input.file, context.workspace))];
    if (!urls.length) throw new Error("Give urls (hosts or URLs) or a workspace file listing them");
    return checkSites(urls.slice(0, 5000), {
      via: input.via ?? "auto",
      ...(input.paths?.length ? { paths: input.paths.slice(0, 20) } : {}),
      ...(input.expect ? { expect: input.expect } : {}),
      ...(input.readiness === true ? { readiness: true } : {}),
    });
  }
  if (input.action === "find")
    return findList(require(input.query, "query"), {
      columns: input.columns ?? { name: "name" },
      ...(input.criteria ? { criteria: input.criteria } : {}),
      perQuery: input.limit ?? 10,
      ...browser,
      ...(context.model ? { model: (await context.model()) as never } : {}),
    });
  if (input.action === "search")
    return search(require(input.query, "query"), {
      limit: input.limit ?? 10,
      ...(input.engine ? { engine: input.engine } : {}),
      ...browser,
    });
  const url = require(input.url, "url");
  if (input.action === "scrape")
    return scrape(url, {
      formats,
      render,
      ...browser,
      ...(input.query ? { query: input.query } : {}),
    });
  if (input.action === "map")
    return mapSite(url, {
      limit: input.limit ?? 500,
      ...(input.query ? { search: input.query } : {}),
    });
  return crawl({
    url,
    limit: input.limit ?? 25,
    formats,
    render,
    ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
    ...(input.include ? { include: input.include } : {}),
    ...(input.exclude ? { exclude: input.exclude } : {}),
    ...(input.query ? { query: input.query, strategy: "best" as const } : {}),
    ...(input.api ? { api: input.api } : {}),
    ...browser,
  });
}

export const SITE_MAPPER_TOOL_ACTIONS = [
  "sites",
  "code",
  "operations",
  "call",
  "watch",
  "learn",
  "import",
  "explore",
  "build",
  "docs",
  "actions",
  "action",
  "recipe",
  "channel",
  "session",
  "export",
  "heal",
  "coverage",
  "edit",
  "name",
  "describe",
  "signing",
] as const;
export type SiteMapperToolInput = {
  action: (typeof SITE_MAPPER_TOOL_ACTIONS)[number];
  name?: string;
  steps?: string[];
  description?: string;
  change?: string;
  flow?: string;
  url?: string;
  folder?: string;
  repair?: boolean;
  /** restrictions: lift the API pause, volume cap, pace or 429 slowdown; also a per-call override. */
  restrictions?: Record<string, unknown>;
  /** restrictions: apply only for this run instead of saving beside the site (default saves). */
  persist?: boolean;
  actions?: boolean;
  site?: string;
  sites?: string[];
  goal?: string;
  operation?: string;
  params?: Record<string, unknown>;
  /** ability: batch inputs on a read ability (cap 20), paced; writes stay one per call. */
  inputs?: Record<string, unknown>[];
  transport?: "auto" | "page" | "direct";
  /** ability: only try this way (api, steps, script, page). */
  via?: "api" | "steps" | "script" | "page";
  /** build: read (default) or write. */
  kind?: "read" | "write";
  /** ability (lists): rows per page, and next_cursor from the previous page. */
  limit?: number;
  cursor?: string;
  /** ability: run its stored test cases instead. */
  test?: boolean;
  files?: string[];
  key?: string;
  grep?: string | string[];
  maxFiles?: number;
  maxBytes?: number;
};

export const HOW_TO_CALL =
  "Pass params flat: path and query parameters and top-level body fields by name. Required inputs must be passed; an optional input left out is filled with what the site sent (each operation's defaults list them). Use body: {...} for deeper body fields. maxItems reads every page, only on a paginated operation.";

const siteMapperParameters: JsonObjectSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...SITE_MAPPER_TOOL_ACTIONS] },
    name: {
      type: "string",
      maxLength: 200,
      description:
        "For ability: the ability's name, from a `[saved]` line. For action and channel: its name.",
    },
    steps: {
      ...strings,
      maxItems: 20,
      description: "For actions: operation ids in order, to save an action.",
    },
    description: { type: "string", maxLength: 1000 },
    change: {
      type: "string",
      maxLength: 4000,
      description: "For edit: the change in plain English.",
    },
    flow: { type: "string", maxLength: 4000, description: "For describe: the flow to perform." },
    url: { type: "string", maxLength: 2000, description: "For describe: the page to start at." },
    folder: {
      type: "string",
      maxLength: 500,
      description: "For export: the folder to write into.",
    },
    repair: { type: "boolean", description: "For heal: re-record failing operations." },
    ...siteRestrictionParameters,
    actions: { type: "boolean", description: "For explore: also map actions in dry run." },
    site: {
      type: "string",
      maxLength: 200,
      description: "For ability, optional: the name is looked up on every site.",
    },
    sites: {
      type: "array",
      items: { type: "string", maxLength: 500 },
      maxItems: 10,
      description: "For explore: site names or URLs to map.",
    },
    goal: {
      type: "string",
      maxLength: 2000,
      description: "For explore: extra things to do. For build: the task the ability does.",
    },
    kind: {
      type: "string",
      enum: ["read", "write"],
      description: "For build: read (default) or write; a write is learned in dry run.",
    },
    operation: {
      type: "string",
      maxLength: 200,
      description: "For call, watch and signing: the operation, from an `[api]` line.",
    },
    params: {
      type: "object",
      description: "For call, ability, watch and channel: the inputs, flat by name.",
    },
    inputs: {
      type: "array",
      items: { type: "object" },
      maxItems: 20,
      description:
        "For a read ability: run one call per input (cap 20), paced. Answers {items:[{input, ok, result|error}]}; the single params shape is unchanged and writes stay one per call.",
    },
    transport: { type: "string", enum: ["auto", "page", "direct"] },
    via: { type: "string", enum: ["api", "steps", "script", "page"] },
    files: {
      type: "array",
      items: { type: "string", maxLength: 500 },
      maxItems: 20,
      description: "For learn/import: capture files in the workspace.",
    },
    key: {
      type: "string",
      maxLength: 100,
      description:
        "For watch: the item identifier. For a write ability: an idempotency key; the same key never applies twice within a day.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 500,
      description:
        "For a list ability: rows per page; the answer is {items, next_cursor, has_more}.",
    },
    cursor: {
      type: "string",
      maxLength: 4000,
      description: "For a list ability: next_cursor from the previous page, exactly as returned.",
    },
    test: { type: "boolean", description: "For ability: run its stored test cases instead." },
    grep: {
      oneOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 20 }],
      description: "For code: a string or regex to match in chunks and manifests.",
    },
    maxFiles: { type: "integer", minimum: 1, maximum: 200 },
    maxBytes: { type: "integer", minimum: 10000, maximum: 8000000 },
  },
  required: ["action"],
  additionalProperties: false,
};

export const siteMapperTool: AgentToolDefinition<SiteMapperToolInput> = {
  name: "site_mapper",
  description:
    "Work a site: call what is mapped, learn what is not. `[api]` lines on the first turn are mapped reads: call, with site, operation and params. `[saved]` lines are saved abilities: ability, with site, name and params — call cannot run an ability. When one covers the request and its inputs are given, make that call now; sites and operations are for when nothing on the turn fits. build makes one tested ability for a task (goal) by doing it once in a background tab, a write learned in dry run; ability lists or runs one; watch returns only what is new; channel listens on a live feed. docs, heal, coverage, edit, name, describe, signing, session, export, explore, import and code map, read and keep the rest. restrictions lifts pauses, caps and slowdowns in plain English. Calls use the user's logins.",
  actions: [
    { name: "sites", params: [] },
    { name: "code", params: ["url", "grep", "maxFiles", "maxBytes"] },
    { name: "operations", params: ["site"] },
    { name: "call", params: ["site", "operation", "params", "transport", "restrictions"] },
    {
      name: "watch",
      params: ["site", "operation", "params", "transport", "key", "restrictions"],
    },
    { name: "learn", params: ["site", "files"] },
    { name: "import", params: ["site", "files"] },
    { name: "explore", params: ["site", "sites", "goal", "actions"] },
    { name: "build", params: ["site", "goal", "name", "kind", "params"] },
    { name: "docs", params: ["site"] },
    {
      name: "ability",
      params: [
        "site",
        "name",
        "params",
        "inputs",
        "via",
        "key",
        "limit",
        "cursor",
        "test",
        "restrictions",
      ],
    },
    { name: "channel", params: ["site", "name", "params"] },
    { name: "session", params: ["site"] },
    { name: "export", params: ["site", "folder"] },
    { name: "heal", params: ["site", "repair"] },
    { name: "coverage", params: ["site"] },
    { name: "edit", params: ["site", "change"] },
    { name: "name", params: ["site"] },
    { name: "describe", params: ["site", "flow", "url", "change"] },
    { name: "signing", params: ["site", "operation", "name"] },
    {
      name: "restrictions",
      params: ["site", "restrictions", "persist"],
    },
  ],
  parameters: siteMapperParameters,
  run: (input, context) =>
    withNamedErrors(async () => {
      const site = input.site ? siteName(input.site) : undefined;
      try {
        return withRestrictionNotices(site, await runSiteMapper(input, context));
      } catch (error) {
        throw appendRestrictionNotices(site, error);
      }
    }),
};

async function runSiteMapper(
  input: SiteMapperToolInput,
  context: AgentToolContext,
): Promise<unknown> {
  if (input.action === "sites") return { sites: await listSites() };
  // Every action that reaches a site checks it against the user's blocked sites first.
  for (const named of [input.site, input.url, ...(input.sites ?? [])])
    await assertSiteAllowed(named);
  const requested = parseRestrictionOverrides(input.restrictions);
  if (requested && input.site) applyRestrictionOverrides(siteName(input.site), requested);
  if (input.action === "code") {
    if (!input.url?.trim() && !input.site?.trim())
      throw new Error("INVALID_INPUT: code needs url or site: the page whose code to read");
    return readSiteCode(input.url ?? input.site ?? "", {
      ...(input.grep ? { grep: input.grep } : {}),
      ...(input.maxFiles ? { maxFiles: input.maxFiles } : {}),
      ...(input.maxBytes ? { maxBytes: input.maxBytes } : {}),
    });
  }
  if (input.action === "build") {
    if (!input.site || !input.goal)
      throw new Error("Give site and goal: the task the new ability should do");
    return buildAbility(input.site, input.goal, {
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.params ? { example: input.params } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
      ...(context.model ? { model: (await context.model()) as never } : {}),
    });
  }
  if (input.action === "explore") {
    const sites = input.sites?.length ? input.sites : input.site ? [input.site] : [];
    if (!sites.length) throw new Error("Give sites: the names or URLs of the sites to map");
    return {
      howToCall: HOW_TO_CALL,
      results: await explore(sites, {
        ...(input.goal ? { goal: input.goal } : {}),
        ...(input.actions === true ? { actions: true } : {}),
        ...(context.model ? { model: (await context.model()) as never } : {}),
      }),
    };
  }
  if (input.action === "learn" || input.action === "import")
    return learnCaptures(input, context.workspace);
  if ((input.action as string) === "ability" && !input.site) {
    // Without a site: find the ability by name on every site, or list them all.
    const found = await findAbilities(input.name);
    if (input.name && found.length === 1)
      return runSiteMapper({ ...input, site: found[0]!.site, name: found[0]!.name }, context);
    return found.length || !input.name
      ? { abilities: found, next: "call again with site and name" }
      : {
          abilities: [],
          note: `no saved ability is called ${input.name}; site_mapper sites lists the sites`,
        };
  }
  const site = normalizeSite(input);
  if (input.action === "operations") return describeOperations(site);
  if (input.action === "call") {
    if (!input.operation) throw new Error("Give the operation id (see the operations action)");
    if (!input.transport || input.transport === "auto")
      return healingCall(site, input.operation, (input.params ?? {}) as never);
    const api = await siteMapper(site, { transport: input.transport });
    return api.call(input.operation, (input.params ?? {}) as never);
  }
  if (input.action === "watch") {
    if (!input.operation)
      throw new Error("Give the operation id to watch (see the operations action)");
    return watch(site, input.operation, (input.params ?? {}) as never, {
      transport: input.transport ?? "auto",
      ...(input.key ? { key: input.key } : {}),
    });
  }
  if (isSiteToolAction(input.action))
    return runSiteToolAction(input.action, {
      ...(input as unknown as Record<string, never>),
      site,
      ...(context.model ? { model: () => context.model!().then((model) => model as never) } : {}),
      ...(input.folder && context.workspace
        ? { folder: resolve(context.workspace, input.folder) }
        : {}),
    });
  throw new Error(`Unsupported site_mapper action ${input.action}`);
}

async function learnCaptures(input: SiteMapperToolInput, workspace?: string): Promise<unknown> {
  const site = normalizeSite(input);
  if (!workspace) throw new Error("This tool needs a workspace for capture files");
  if (!input.files?.length)
    throw new Error(
      "learn/import needs capture files in the workspace (a HAR export or mitmproxy flows).",
    );
  const root = resolve(workspace);
  const paths = input.files.map((file) => resolve(root, file));
  if (paths.some((path) => !path.startsWith(root)))
    throw new Error("Capture files must be inside the workspace");
  await checkCaptures(paths);
  await importCaptures(site, paths);
  const result = await rebuild(site);
  return {
    site,
    howToCall: HOW_TO_CALL,
    version: result.version,
    changed: result.changed,
    operations: result.model.operations.map(describeOperation),
  };
}

async function describeOperations(site: string): Promise<unknown> {
  const model = await loadCurrentModel(site);
  const blocked = model ? undefined : await learnBlocked(site);
  if (blocked) throw new Error(blocked);
  if (!model)
    throw new Error(
      `${site} has no API yet. Fastest learn: site_mapper({action:"explore", sites:[${JSON.stringify(site)}]}) records search, product, price and link. Until then, use the page.`,
    );
  return { site, howToCall: HOW_TO_CALL, operations: model.operations.map(describeOperation) };
}

type SiteOperation = NonNullable<Awaited<ReturnType<typeof loadModel>>>["operations"][number];

function bodyFields(op: SiteOperation): Record<string, unknown> | undefined {
  const properties = Object.keys(
    (op.requestBody?.schema.properties as Record<string, unknown> | undefined) ?? {},
  );
  if (!properties.length) return undefined;
  let sample: Record<string, unknown> = {};
  try {
    sample = JSON.parse(op.samples.at(-1)?.requestBody ?? "{}") as Record<string, unknown>;
  } catch {
    // a form or text body: names only
  }
  return Object.fromEntries(
    properties.slice(0, 25).map((name) => {
      const value = JSON.stringify(sample[name] ?? null);
      return [name, value.length > 60 ? value.slice(0, 60) + "." : JSON.parse(value)];
    }),
  );
}

function describeOperation(op: SiteOperation): Record<string, unknown> {
  const body = bodyFields(op);
  const defaults = filledDefaults(op);
  return {
    id: op.id,
    what: describeCatalogOperation(op),
    method: op.method,
    path: op.path,
    role: op.role,
    effect: operationEffect(op),
    params: visibleParams(op).map((param) => `${param.name}${paramRequired(param) ? "" : "?"}`),
    ...(body ? { bodyFields: body } : {}),
    ...(defaults.length ? { defaults } : {}),
    ...(op.pagination ? { paginated: true } : {}),
  };
}

/** Saved abilities across every mapped site, matched by name (case and separators ignored). */
async function findAbilities(
  name: string | undefined,
): Promise<{ site: string; name: string; what?: string }[]> {
  const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const wanted = name ? squash(name) : "";
  const sites = await listSites();
  const lists = await Promise.all(
    sites.map(async ({ site }) =>
      (await listAbilities(site).catch(() => [])).map((ability) => ({
        site,
        name: ability.name,
        ...(ability.description ? { what: ability.description } : {}),
      })),
    ),
  );
  const all = lists.flat().filter((item) => !wanted || squash(item.name) === wanted);
  return wanted ? all : all.slice(0, 50);
}

function normalizeSite(input: SiteMapperToolInput): string {
  const value = input.site ?? (input.action !== "name" ? input.name : undefined);
  if (!value) throw new Error("Give the site, for example shop.example.com");
  const site = siteName(value);
  if (!site) throw new Error(`Give the site, for example shop.example.com, not ${value}`);
  return site;
}

function require(value: string | undefined, what: string): string {
  if (!value) throw new Error(`Give the ${what}`);
  return value;
}

async function urlsFromFile(file: string | undefined, workspace?: string): Promise<string[]> {
  if (!file) return [];
  const path = workspace ? resolve(workspace, file) : resolve(file);
  if (workspace && !path.startsWith(resolve(workspace)))
    throw new Error("The file must be in this chat's workspace");
  const text = await readFile(path, "utf8");
  try {
    const value = JSON.parse(text) as unknown;
    const items = Array.isArray(value) ? value : Object.values(value as object).flat();
    return items.map((item) =>
      typeof item === "string"
        ? item
        : String((item as { url?: string }).url ?? (item as { host?: string }).host ?? ""),
    );
  } catch {
    return text.split(/\s+/);
  }
}

/** Builds the JSON schema a host exposes: only allowed actions and their fields. */
export function toolSchema<Input extends Record<string, unknown>>(
  definition: AgentToolDefinition<Input>,
  allowed: readonly string[],
  omit: readonly string[] = [],
): JsonObjectSchema {
  const actions = new Map(definition.actions.map((action) => [action.name, action]));
  const names = new Set(["action"]);
  for (const name of allowed) {
    const action = actions.get(name);
    if (!action) throw new Error(`${definition.name} has no action ${name}`);
    for (const param of action.params) if (!omit.includes(param)) names.add(param);
  }
  const properties = Object.fromEntries(
    Object.entries(definition.parameters.properties).filter(([name]) => names.has(name)),
  );
  properties.action = {
    ...(properties.action as Record<string, unknown>),
    enum: [...allowed],
  };
  return { ...definition.parameters, properties };
}

/**
 * Every failure a tool returns is one of the shared codes with its recovery hint, so the model
 * never sees a bare stack message; one no code names is INTERNAL, a bug to fix.
 */
const KIND_CODES: Partial<Record<string, ErrorCode>> = {
  challenged: "BOT_WALL",
  "signed-out": "SIGNED_OUT",
  "missing-input": "INVALID_INPUT",
  "browser-offline": "BROWSER_OFFLINE",
  broken: "SITE_BROKEN",
};

export async function withNamedErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(namedErrorText(error), { cause: error });
  }
}

/** A tool failure as the model sees it: led by its shared code, with the recovery hint. */
export function namedErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("\nHint: ") && isErrorCode(/^[A-Z_]+/.exec(message)?.[0] ?? ""))
    return message;
  const code = KIND_CODES[errorKind(error)] ?? classifyError(error);
  const detail = message.startsWith(code)
    ? message.slice(code.length).replace(/^:\s*/, "")
    : message;
  return describeError(code, detail);
}
