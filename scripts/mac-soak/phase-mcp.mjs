import { spawn } from "node:child_process";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  freeLocalPort,
  parseTrailingJson,
  resolveGraftCommand,
  runGraft,
  waitFor,
} from "./cli-exec.mjs";
import { graftDataDir, siteDir, siteToApiHome } from "./graft-paths.mjs";
import { listTabCount, tabLeak } from "./graft-tabs.mjs";
import { scanTextForLeaks } from "./leak-guard.mjs";
import { createHttpMcpClient, createStdioMcpClient } from "./mcp-client.mjs";

export function normalizeSiteHost(siteUrl) {
  const trimmed = String(siteUrl).trim();
  const host = /^[a-z]+:\/\//i.test(trimmed)
    ? new URL(trimmed).host
    : (trimmed.split("/")[0] ?? trimmed);
  return host.toLowerCase().replace(/^www\./, "");
}

const SEARCH_HINTS = {
  "hn.algolia.com": "https://hn.algolia.com/api/v1/search?query=dune (read parameter: query)",
  "pokeapi.co": "https://pokeapi.co/api/v2/pokemon/ditto (no parameter needed)",
  "openlibrary.org": "https://openlibrary.org/search.json?q=dune (read parameter: q)",
  "en.wikipedia.org":
    "https://en.wikipedia.org/w/rest.php/v1/search/title?q=dune&limit=10 (read parameter: q)",
  "huggingface.co":
    "https://huggingface.co/api/quicksearch?type=model&q=dune (read parameters: type and q)",
};

/** The sites this phase proves: the primary fresh site plus an optional second real site. */
export function mappingTargets(ctx) {
  const primary = { url: ctx.site, host: normalizeSiteHost(ctx.site) };
  const targets = [primary];
  if (ctx.dualSite && ctx.secondSite) {
    const second = { url: ctx.secondSite, host: normalizeSiteHost(ctx.secondSite) };
    if (second.host !== primary.host) targets.push(second);
  }
  return targets;
}

export function buildMappingPrompt(siteUrl, host) {
  const hint = SEARCH_HINTS[host];
  // A real site has its own search; never invent a toy /search.json path for it.
  const endpoint = hint
    ? ` (${hint})`
    : " (use the site's own search box or a read request it already makes)";
  return [
    `Visit ${siteUrl} in Chrome and map its live read API into saved site abilities.`,
    `Trigger the site's live search or read endpoint${endpoint}, record what actually happened with site_mapper, and save at least one working read ability for ${host}.`,
    "Keep the query values that endpoint actually sent as the operation's defaults, and verify the saved operation/ability answers with real data.",
    "Summarize the operation id.",
  ].join(" ");
}

async function clearPriorSiteMap(host) {
  const candidates = [siteDir(host), join(siteToApiHome(), "sites", host.replace(/:/g, "_"))];
  for (const dir of candidates) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function buildMappingSummary(runRes, chatResult, sites, abilities, host, model) {
  const mappedSite = Array.isArray(sites) ? sites.find((site) => site.site === host) : undefined;
  const abilitiesCount = Array.isArray(abilities) ? abilities.length : 0;
  return {
    ok: runRes.code === 0 && chatResult?.status === "finished",
    mapped: Boolean(mappedSite) || abilitiesCount > 0,
    operationsCount: mappedSite?.operations ?? 0,
    abilitiesCount,
    chatResult: chatResult ? { ...chatResult, model } : undefined,
  };
}

async function driveFreshSiteMapping(target, model, thinking) {
  const res = await runGraft(
    [
      "run",
      buildMappingPrompt(target.url, target.host),
      "--model",
      model,
      "--thinking",
      thinking,
      "--timeout",
      "6",
      "--json",
    ],
    { timeoutMs: 330_000 },
  );
  const parsed = parseTrailingJson(res.stdout);
  const chatResult = Array.isArray(parsed) ? parsed[0] : undefined;
  const sitesRes = await runGraft(["sites", "--json"], { timeoutMs: 15_000 });
  const abilitiesRes = await runGraft(["abilities", "list", target.host, "--json"], {
    timeoutMs: 15_000,
  });
  return buildMappingSummary(
    res,
    chatResult,
    parseTrailingJson(sitesRes.stdout),
    parseTrailingJson(abilitiesRes.stdout),
    target.host,
    model,
  );
}

/** Every `site/id · effect · description` line a graft_find answer carries, as plain refs. */
export function extractRefs(findResult) {
  const text = findResult?.content?.[0]?.text ?? "";
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).split(" · ")[0].trim()).filter(Boolean);
    }
  } catch {
    // Fall through to the plain-text form.
  }
  return [...text.matchAll(/^([a-z0-9.-]+\.(?:[a-z]{2,})\/[A-Za-z0-9_.-]+)/gim)].map(
    (match) => match[1],
  );
}

/** Read a param name/value pair from an operation description ("q: required, e.g. dune"). */
export function defaultParamsFromFind(detailResult) {
  const text = detailResult?.content?.[0]?.text ?? "";
  const params = {};
  const declared =
    /([A-Za-z_][A-Za-z0-9_.-]*)\s*(?:\([^)]*\))?\s*:[^\n;]{0,120}?(?:defaults to|e\.g\.)\s*([^\s,;)]+)/g;
  for (const match of text.matchAll(declared)) {
    const value = match[2].replace(/^["']|["']$/g, "");
    if (match[1] && value) params[match[1]] = value;
  }
  // Only add the familiar search names when the declaration names them; never invent params.
  if (!Object.keys(params).length) {
    if (/\b(q|query|search|term)\b\s*[:?]/.test(text) || text.includes('"q"')) params.q = "dune";
  }
  return params;
}

function callPreview(result) {
  return String(result?.content?.[0]?.text ?? "").slice(0, 300);
}

/**
 * A ref to call. The rung-0 replay already chose a GET read operation, so use its ref; a ref
 * discovered by search is only used when its declaration says `read`, never a write or auth op.
 */
async function readRef(client, target) {
  if (target.ref) return { ref: target.ref, detail: undefined, source: "rung-0" };
  const found = await client.request("tools/call", {
    name: "graft_find",
    arguments: { query: target.host },
  });
  for (const ref of extractRefs(found)) {
    if (!ref.startsWith(`${target.host}/`)) continue;
    const detail = await client.request("tools/call", { name: "graft_find", arguments: { ref } });
    if (detail?.effect === "read") return { ref, detail, source: "find" };
  }
  return { ref: null, detail: undefined, source: "none" };
}

async function exerciseSite(client, target) {
  const chosen = await readRef(client, target);
  if (!chosen.ref) {
    const fallback = await client.request("tools/call", {
      name: "browser_code",
      arguments: { code: "return (await browser.tabs()).length;" },
    });
    return {
      host: target.host,
      ref: null,
      refSource: "none",
      mappedCallSucceeded: false,
      callIsError: fallback?.isError === true,
      callPreview: callPreview(fallback),
    };
  }
  const detail =
    chosen.detail ??
    (await client.request("tools/call", { name: "graft_find", arguments: { ref: chosen.ref } }));
  const params = target.params ?? defaultParamsFromFind(detail);
  const call = await client.request("tools/call", {
    name: "graft_call",
    arguments: { ref: chosen.ref, params },
  });
  return {
    host: target.host,
    ref: chosen.ref,
    refSource: chosen.source,
    mappedCallSucceeded: call?.isError !== true,
    callIsError: call?.isError === true,
    callPreview: callPreview(call),
  };
}

async function exerciseMcpSession(client, targets) {
  const init = await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "mac-soak-client", version: "1.0.0" },
  });
  await client.notify("notifications/initialized", {});
  const listed = await client.request("tools/list", {});
  const toolNames = (listed?.tools ?? []).map((tool) => tool.name);
  const sites = [];
  for (const target of targets) sites.push(await exerciseSite(client, target));
  return {
    protocolVersion: init?.protocolVersion,
    toolNames,
    sites,
    mappedCallSucceeded: sites.every((site) => site.mappedCallSucceeded),
    discoveredRef: sites.find((site) => site.ref)?.ref ?? null,
    callIsError: sites.some((site) => site.callIsError),
    callPreview: sites.find((site) => site.callPreview)?.callPreview ?? "",
  };
}

async function testStdioMcp(targets) {
  const cli = resolveGraftCommand();
  const client = createStdioMcpClient({ command: process.execPath, args: [cli, "mcp"] });
  try {
    const summary = await exerciseMcpSession(client, targets);
    return { ok: summary.toolNames.includes("graft_find") && !summary.callIsError, ...summary };
  } finally {
    await client.close();
  }
}

async function startHttpServer(port) {
  const cli = resolveGraftCommand();
  const child = spawn(process.execPath, [cli, "mcp", "--http", "--port", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let readyLine = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    readyLine += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const ready = await waitFor(async () => readyLine.includes("Streamable HTTP"), 20_000, 250);
  if (!ready) {
    child.kill("SIGTERM");
    throw new Error(`graft mcp --http failed to listen on ${port}: ${stderr.slice(-300)}`);
  }
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    stop: async () => {
      if (child.exitCode === null) child.kill("SIGTERM");
      await waitFor(async () => child.exitCode !== null, 5000, 150);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

async function httpMcpProof(port, targets, token) {
  const server = await startHttpServer(port);
  try {
    const unauth = createHttpMcpClient({ url: server.url });
    const unauthReply = await unauth.post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const client = createHttpMcpClient({ url: server.url, token });
    const summary = await exerciseMcpSession(client, targets);
    await client.close();
    const revokeRes = await runGraft(["mcp", "token", "revoke", "--name", "mac-soak-client"], {
      timeoutMs: 15_000,
    });
    const postRevoke = await client.post({ jsonrpc: "2.0", id: 99, method: "tools/list" });
    return {
      ok:
        unauthReply.status === 401 &&
        revokeRes.code === 0 &&
        postRevoke.status === 401 &&
        !summary.callIsError,
      unauthStatus: unauthReply.status,
      postRevokeStatus: postRevoke.status,
      tokenRevoked: revokeRes.code === 0,
      ...summary,
    };
  } finally {
    await runGraft(["mcp", "token", "revoke", "--name", "mac-soak-client"], {
      timeoutMs: 10_000,
    }).catch(() => undefined);
    await server.stop();
  }
}

async function testHttpMcp(targets) {
  const tokenRes = await runGraft(["mcp", "token", "create", "--name", "mac-soak-client"], {
    timeoutMs: 15_000,
  });
  const token = tokenRes.stdout.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
  if (tokenRes.code !== 0 || !token.startsWith("graft_mcp_")) {
    return { ok: false, error: "Failed to create MCP bearer token" };
  }
  const port = await freeLocalPort();
  return httpMcpProof(port, targets, token);
}

async function collectFiles(dir, files = []) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collectFiles(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/** Saved abilities and operations must never carry a cookie, bearer value or API key in the clear. */
async function scanSavedAbility(host) {
  const files = await collectFiles(siteDir(host));
  const findings = [];
  let scanned = 0;
  for (const file of files) {
    if (!/\.(json|js|mjs|ts|md|txt|har)$/i.test(file)) continue;
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    scanned += 1;
    const text = await readFile(file, "utf8").catch(() => "");
    for (const hit of scanTextForLeaks(text)) findings.push({ file, pattern: hit.pattern });
    if (/"authorization"\s*:\s*"/i.test(text) && !/\[REDACTED/i.test(text)) {
      findings.push({ file, pattern: "authorization-header" });
    }
  }
  return { ok: findings.length === 0, scanned, findings: findings.slice(0, 20) };
}

async function ledgerLines() {
  const path = join(graftDataDir(), "tool-usage.jsonl");
  const raw = await readFile(path, "utf8").catch(() => "");
  return raw.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
}

const READ_WORDS = /(search|query|find|suggest|autocomplete|lookup|opensearch|list|browse)/i;
const DUMP_WORDS = /(config|dump|debug|diagnostic|health|ping|meta|stats|status|report|log)/i;

/** Prefer the read an agent would actually use: a search, never a config dump seen once. */
function readOperationScore(op) {
  const text = `${op.id} ${op.path}`;
  let score = 0;
  if (READ_WORDS.test(text)) score += 4;
  if ((op.inputs ?? []).some((name) => /^(q|query|search|term|keywords?)$/i.test(name))) score += 3;
  if (op.capabilities?.includes("search")) score += 2;
  if (DUMP_WORDS.test(text)) score -= 4;
  return score;
}

const SEARCH_PARAM = /^(q|query|search|term|keywords?)$/i;

/** The GET reads that are safe to replay: never a write, never a form post. */
function readCandidates(operations) {
  return operations.filter(
    (op) =>
      op.method === "GET" &&
      !op.capabilities?.includes("irreversible") &&
      !op.capabilities?.includes("write"),
  );
}

/** Caller inputs the map already fills, plus the familiar search word when one is declared. */
function readParams(read) {
  const params = {};
  for (const name of read.inputs ?? []) {
    const value = read.defaults?.[name] ?? read.examples?.[name];
    if (value !== undefined && value !== "") params[name] = value;
  }
  if (!Object.keys(params).some((name) => SEARCH_PARAM.test(name))) {
    const search = (read.inputs ?? []).find((name) => SEARCH_PARAM.test(name));
    if (search) params[search] = "dune";
  }
  return params;
}

export function pickReadOperation(ops) {
  const operations = Array.isArray(ops?.operations) ? ops.operations : [];
  // Never replay a write: rung-0 proves a read costs no model turn, not that it can post.
  const read = [...readCandidates(operations)].sort(
    (left, right) => readOperationScore(right) - readOperationScore(left),
  )[0];
  if (!read) return undefined;
  return { id: read.id, params: readParams(read), method: read.method };
}

/** Rung-0: the saved site API answers with no model turn and leaves no tab behind. */
async function replayRungZero(host, operation) {
  const tabsBefore = await listTabCount();
  const usageBefore = await ledgerLines();
  const res = await runGraft(
    ["call", host, operation.id, JSON.stringify(operation.params), "--transport", "page"],
    { timeoutMs: 120_000 },
  );
  const tabsAfter = await listTabCount();
  const usageAfter = await ledgerLines();
  return {
    ok:
      res.code === 0 &&
      usageBefore === usageAfter &&
      tabLeak(tabsBefore, tabsAfter).leakedTabs === 0,
    operation: operation.id,
    exitCode: res.code,
    modelCalls: usageAfter - usageBefore,
    tabs: tabLeak(tabsBefore, tabsAfter),
    bytes: res.stdout.trim().length,
    error: res.code === 0 ? undefined : res.stderr.trim().slice(-300),
  };
}

async function exportOpenApi(ctx, host) {
  const out = join(ctx.outDir, "site-api-export", host.replace(/[^a-z0-9.-]/gi, "-"));
  const res = await runGraft(["export", host, "--out", out], { timeoutMs: 90_000 });
  const spec = await readFile(join(out, "openapi.json"), "utf8").catch(() => "");
  let pathCount;
  try {
    pathCount = Object.keys(JSON.parse(spec).paths ?? {}).length;
  } catch {
    pathCount = 0;
  }
  return { ok: res.code === 0 && pathCount > 0, exitCode: res.code, pathCount };
}

async function mapTarget(ctx, target) {
  await clearPriorSiteMap(target.host);
  const mapping = await driveFreshSiteMapping(target, ctx.model, ctx.thinking);
  const abilityLeak = await scanSavedAbility(target.host);
  const ops = parseTrailingJson(
    (await runGraft(["ops", target.host, "--json"], { timeoutMs: 20_000 })).stdout,
  );
  const operation = pickReadOperation(ops);
  const rungZero = operation
    ? await replayRungZero(target.host, operation)
    : { ok: false, error: "No mapped read operation to replay" };
  const openapi = await exportOpenApi(ctx, target.host);
  return {
    site: target.url,
    host: target.host,
    mapping,
    abilityLeak,
    rungZero,
    openapi,
    ref: operation ? `${target.host}/${operation.id}` : null,
    params: operation ? operation.params : undefined,
    chatResult: mapping.chatResult,
  };
}

export async function runMcpPhase(ctx) {
  const targets = mappingTargets(ctx);
  const sites = [];
  for (const target of targets) sites.push(await mapTarget(ctx, target));
  const abilitiesTest = await runGraft(["abilities", "test", "--all"], { timeoutMs: 180_000 });
  const mcpTargets = sites.map((site) => ({
    host: site.host,
    ref: site.ref,
    params: site.params,
  }));
  const stdio = await testStdioMcp(mcpTargets);
  const streamableHttp = await testHttpMcp(mcpTargets);
  const primary = sites[0];
  const proof = {
    site: primary.site,
    host: primary.host,
    secondSite: sites[1]?.site ?? null,
    mapping: {
      ok: primary.mapping.ok,
      mapped: primary.mapping.mapped,
      operationsCount: primary.mapping.operationsCount,
      abilitiesCount: primary.mapping.abilitiesCount,
    },
    abilitiesTest: { ok: abilitiesTest.code === 0, exitCode: abilitiesTest.code },
    abilityLeak: primary.abilityLeak,
    rungZero: primary.rungZero,
    openapi: primary.openapi,
    sites: sites.map((site) => ({
      site: site.site,
      host: site.host,
      mapping: site.mapping,
      abilityLeak: site.abilityLeak,
      rungZero: site.rungZero,
      openapi: site.openapi,
    })),
    stdio,
    streamableHttp,
  };
  await writeFile(
    join(ctx.outDir, "mcp-proof.json"),
    `${JSON.stringify(proof, null, 2)}\n`,
    "utf8",
  );
  const siteOk = (site) =>
    (site.mapping.mapped || site.mapping.ok) &&
    site.abilityLeak.ok &&
    site.rungZero.ok &&
    site.openapi.ok;
  const ok = stdio.ok && streamableHttp.ok && proof.abilitiesTest.ok && sites.every(siteOk);
  return {
    ok,
    proof,
    chatResults: sites.map((site) => site.chatResult).filter(Boolean),
  };
}
