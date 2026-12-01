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

async function clearPriorSiteMap(host) {
  const candidates = [siteDir(host), join(siteToApiHome(), "sites", host.replace(/:/g, "_"))];
  for (const dir of candidates) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function buildMappingSummary(runRes, chatResult, sites, abilities, host, model) {
  const mappedSite = Array.isArray(sites) ? sites.find((s) => s.site === host) : undefined;
  const abilitiesCount = Array.isArray(abilities) ? abilities.length : 0;
  return {
    ok: runRes.code === 0 && chatResult?.status === "finished",
    mapped: Boolean(mappedSite) || abilitiesCount > 0,
    operationsCount: mappedSite?.operations ?? 0,
    abilitiesCount,
    chatResult: chatResult ? { ...chatResult, model } : undefined,
  };
}

async function driveFreshSiteMapping(siteUrl, host, model, thinking) {
  const prompt = [
    `Visit ${siteUrl} in Chrome and map its live search API into saved site abilities.`,
    `Perform a search for "dune" on ${siteUrl} (or trigger its live search endpoint such as /search.json?q=dune),`,
    `record and build the site API with site_mapper, and save at least one working read ability for ${host}.`,
    `Verify the saved operation/ability works and summarize the operation id.`,
  ].join(" ");
  const res = await runGraft(
    ["run", prompt, "--model", model, "--thinking", thinking, "--timeout", "6", "--json"],
    { timeoutMs: 370_000 },
  );
  const parsed = parseTrailingJson(res.stdout);
  const chatResult = Array.isArray(parsed) ? parsed[0] : undefined;
  const sitesRes = await runGraft(["sites", "--json"], { timeoutMs: 15_000 });
  const abilitiesRes = await runGraft(["abilities", "list", host, "--json"], { timeoutMs: 15_000 });
  return buildMappingSummary(
    res,
    chatResult,
    parseTrailingJson(sitesRes.stdout),
    parseTrailingJson(abilitiesRes.stdout),
    host,
    model,
  );
}

function extractFirstRef(findResult, host) {
  const text = findResult?.content?.[0]?.text ?? "";
  try {
    const arr = JSON.parse(text);
    if (Array.isArray(arr) && arr.length > 0) return String(arr[0]).split(" · ")[0].trim();
  } catch {
    // Fall back to regex extraction.
  }
  const match = new RegExp(`${host.replace(/\./g, "\\.")}/[A-Za-z0-9_.-]+`).exec(text);
  return match?.[0];
}

function defaultParamsFromFind(detailResult) {
  const text = detailResult?.content?.[0]?.text ?? "";
  if (text.includes('"q"') || text.includes("q:") || text.includes("q?:")) return { q: "dune" };
  if (text.includes('"query"') || text.includes("query:")) return { query: "dune" };
  return {};
}

async function callMcpSampleTool(client, ref) {
  if (!ref) {
    return client.request("tools/call", {
      name: "browser_code",
      arguments: { code: "return (await browser.tabs()).length;" },
    });
  }
  const detail = await client.request("tools/call", { name: "graft_find", arguments: { ref } });
  const params = defaultParamsFromFind(detail);
  return client.request("tools/call", { name: "graft_call", arguments: { ref, params } });
}

async function exerciseMcpSession(client, host) {
  const init = await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "mac-soak-client", version: "1.0.0" },
  });
  await client.notify("notifications/initialized", {});
  const listed = await client.request("tools/list", {});
  const toolNames = (listed?.tools ?? []).map((t) => t.name);
  const found = await client.request("tools/call", {
    name: "graft_find",
    arguments: { query: host },
  });
  const ref = extractFirstRef(found, host);
  const callResult = await callMcpSampleTool(client, ref);
  return {
    protocolVersion: init?.protocolVersion,
    toolNames,
    discoveredRef: ref ?? null,
    mappedCallSucceeded: Boolean(ref) && callResult?.isError !== true,
    callIsError: callResult?.isError === true,
    callPreview: String(callResult?.content?.[0]?.text ?? "").slice(0, 300),
  };
}

async function testStdioMcp(host) {
  const cli = resolveGraftCommand();
  const client = createStdioMcpClient({ command: process.execPath, args: [cli, "mcp"] });
  try {
    const summary = await exerciseMcpSession(client, host);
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

async function httpMcpProof(port, host, token) {
  const server = await startHttpServer(port);
  try {
    const unauth = createHttpMcpClient({ url: server.url });
    const unauthReply = await unauth.post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const client = createHttpMcpClient({ url: server.url, token });
    const summary = await exerciseMcpSession(client, host);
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

async function testHttpMcp(host) {
  const tokenRes = await runGraft(["mcp", "token", "create", "--name", "mac-soak-client"], {
    timeoutMs: 15_000,
  });
  const token = tokenRes.stdout.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
  if (tokenRes.code !== 0 || !token.startsWith("graft_mcp_")) {
    return { ok: false, error: "Failed to create MCP bearer token" };
  }
  const port = await freeLocalPort();
  return httpMcpProof(port, host, token);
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

function pickReadOperation(ops) {
  const operations = Array.isArray(ops?.operations) ? ops.operations : [];
  // Never replay a write: rung-0 proves a read costs no model turn, not that it can post.
  const read = operations.find(
    (op) =>
      op.method === "GET" &&
      !op.capabilities?.includes("irreversible") &&
      !op.capabilities?.includes("write"),
  );
  if (!read) return undefined;
  const params = {};
  if (read.inputs?.includes("q")) params.q = "dune";
  else if (read.inputs?.includes("query")) params.query = "dune";
  return { id: read.id, params, method: read.method };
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
  const out = join(ctx.outDir, "site-api-export");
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

export async function runMcpPhase(ctx) {
  const host = normalizeSiteHost(ctx.site);
  await clearPriorSiteMap(host);
  const mapping = await driveFreshSiteMapping(ctx.site, host, ctx.model, ctx.thinking);
  const abilitiesTest = await runGraft(["abilities", "test", "--all"], { timeoutMs: 120_000 });
  const abilityLeak = await scanSavedAbility(host);
  const ops = parseTrailingJson(
    (await runGraft(["ops", host, "--json"], { timeoutMs: 20_000 })).stdout,
  );
  const operation = pickReadOperation(ops);
  const rungZero = operation
    ? await replayRungZero(host, operation)
    : { ok: false, error: "No mapped operation to replay" };
  const openapi = await exportOpenApi(ctx, host);
  const stdio = await testStdioMcp(host);
  const streamableHttp = await testHttpMcp(host);
  const proof = {
    site: ctx.site,
    host,
    mapping: {
      ok: mapping.ok,
      mapped: mapping.mapped,
      operationsCount: mapping.operationsCount,
      abilitiesCount: mapping.abilitiesCount,
    },
    abilitiesTest: { ok: abilitiesTest.code === 0, exitCode: abilitiesTest.code },
    abilityLeak,
    rungZero,
    openapi,
    stdio,
    streamableHttp,
  };
  await writeFile(
    join(ctx.outDir, "mcp-proof.json"),
    `${JSON.stringify(proof, null, 2)}\n`,
    "utf8",
  );
  const ok =
    stdio.ok &&
    streamableHttp.ok &&
    (mapping.mapped || mapping.ok) &&
    proof.abilitiesTest.ok &&
    abilityLeak.ok &&
    rungZero.ok &&
    openapi.ok;
  return { ok, proof, chatResults: mapping.chatResult ? [mapping.chatResult] : [] };
}
