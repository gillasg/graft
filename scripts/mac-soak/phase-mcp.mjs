import { spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  freeLocalPort,
  parseTrailingJson,
  resolveGraftCommand,
  runGraft,
  waitFor,
} from "./cli-exec.mjs";
import { createHttpMcpClient, createStdioMcpClient } from "./mcp-client.mjs";

export function normalizeSiteHost(siteUrl) {
  const trimmed = String(siteUrl).trim();
  const host = /^[a-z]+:\/\//i.test(trimmed)
    ? new URL(trimmed).host
    : (trimmed.split("/")[0] ?? trimmed);
  return host.toLowerCase().replace(/^www\./, "");
}

async function clearPriorSiteMap(host) {
  const root = process.env.SITE_TO_API_HOME || join(homedir(), ".site-to-api");
  const candidates = [join(root, "sites", host), join(root, "sites", host.replace(/:/g, "_"))];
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
    if (Array.isArray(arr) && arr.length > 0) {
      return String(arr[0]).split(" · ")[0].trim();
    }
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

async function testHttpMcp(host) {
  const tokenRes = await runGraft(["mcp", "token", "create", "--name", "mac-soak-client"], {
    timeoutMs: 15_000,
  });
  const token = tokenRes.stdout.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
  if (tokenRes.code !== 0 || !token.startsWith("graft_mcp_")) {
    return { ok: false, error: "Failed to create MCP bearer token" };
  }
  const port = await freeLocalPort();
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

export async function runMcpPhase(ctx) {
  const host = normalizeSiteHost(ctx.site);
  await clearPriorSiteMap(host);
  const mapping = await driveFreshSiteMapping(ctx.site, host, ctx.model, ctx.thinking);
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
    stdio,
    streamableHttp,
  };
  await writeFile(
    join(ctx.outDir, "mcp-proof.json"),
    `${JSON.stringify(proof, null, 2)}\n`,
    "utf8",
  );
  return {
    ok: stdio.ok && streamableHttp.ok && (mapping.mapped || mapping.ok),
    proof,
    chatResults: mapping.chatResult ? [mapping.chatResult] : [],
  };
}
