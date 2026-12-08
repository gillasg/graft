import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import {
  generateStandaloneClient,
  loadFlows,
  loadModel,
  rebuild,
  serve,
  siteName,
} from "@browserkit/tools/site-to-api";
import { runMcpServer, startMcpServer, type McpSurface } from "./mcp.js";
import { serveMcpHttp } from "./mcp-http.js";
import { runWebMcpServer } from "./mcp-webmcp.js";
import { MCP_SERVER_ACTIONS, MCP_SERVERS_HELP, mcpServersCommand } from "./mcp-servers-cmd.js";
import { createToken, readTokens, revokeToken, verifyToken } from "./mcp-tokens.js";

// `graft mcp` (stdio or Streamable HTTP, code or full surface), its per-client tokens,
// `graft rest` (the local REST server, on the same tokens) and `graft compile`.

const out = (line: string) => process.stdout.write(`${line}\n`);

function surfaceOf(args: Args): McpSurface {
  const value = has(args, "memory") ? "memory" : (flag(args, "surface") ?? "code");
  if (!["code", "full", "memory"].includes(value))
    throw new Error("--surface is code, full or memory");
  return value as McpSurface;
}

async function tokenCommand(args: Args): Promise<number> {
  const [, action, positionalName] = args.positional;
  const name = flag(args, "name") ?? positionalName;
  if (action === "create") {
    if (!name) throw new Error("Usage: graft mcp token create --name <client>");
    out(await createToken(name));
    process.stderr.write(`Token for ${name}. It is shown once; Graft keeps only its hash.\n`);
    return 0;
  }
  if (action === "list") {
    const tokens = await readTokens();
    if (has(args, "json"))
      out(
        JSON.stringify(
          tokens.map(({ name, createdAt }) => ({ name, createdAt })),
          null,
          2,
        ),
      );
    else if (!tokens.length) out("No tokens. Create one: graft mcp token create --name <client>");
    else for (const token of tokens) out(`${token.name}\t${token.createdAt}`);
    return 0;
  }
  if (action === "revoke") {
    if (!name) throw new Error("Usage: graft mcp token revoke --name <client>");
    const revoked = await revokeToken(name);
    out(revoked ? `Revoked ${name}.` : `No token named ${name}.`);
    return revoked ? 0 : 1;
  }
  throw new Error("Usage: graft mcp token create|list|revoke [--name <client>]");
}

async function mcpCommand(args: Args): Promise<number> {
  if (args.positional[0] === "token") return tokenCommand(args);
  if (args.positional[0] === "webmcp") return webmcpCommand(args);
  // The raw words keep `-- <command> --its-flags` and repeated --header intact.
  if (MCP_SERVER_ACTIONS.has(args.positional[0] ?? "")) {
    const argv = process.argv.slice(2);
    return mcpServersCommand(argv.slice(argv.indexOf("mcp") + 1));
  }
  const surface = surfaceOf(args);
  if (surface === "memory" && (flag(args, "site") ?? args.positional[0]))
    throw new Error("--memory serves the browser's own memory; it takes no site");
  if (!has(args, "http")) {
    await runMcpServer(flag(args, "site") ?? args.positional[0], { surface });
    return 0;
  }
  let broadcast: (message: Record<string, unknown>) => void = () => undefined;
  const session = await startMcpServer({ surface }, (message) => broadcast(message));
  const server = await serveMcpHttp({
    port: Number(flag(args, "port") ?? 4790),
    receive: (message, send) => session.receive(message, send),
  });
  broadcast = server.broadcast;
  const tokens = await readTokens();
  out(`MCP (Streamable HTTP) at ${server.url}`);
  out(
    tokens.length
      ? `Clients send Authorization: Bearer <token>; tokens: ${tokens.map((token) => token.name).join(", ")}`
      : "No client tokens yet. Create one: graft mcp token create --name <client>",
  );
  await waitForSignal();
  await server.close();
  await session.close();
  return 0;
}

async function webmcpCommand(args: Args): Promise<number> {
  const site = flag(args, "site") ?? args.positional[1];
  const tab = flag(args, "tab");
  await runWebMcpServer({
    ...(site ? { site } : {}),
    ...(tab ? { tab: Number(tab) } : {}),
    shim: has(args, "shim"),
  });
  return 0;
}

async function restCommand(args: Args): Promise<number> {
  const port = flag(args, "port");
  const only = args.positional[0];
  const server = await serve({
    ...(port ? { port: Number(port) } : {}),
    ...(only ? { site: siteName(only) } : {}),
    authorize: async (token) => (await verifyToken(token)) !== undefined,
  });
  out(
    only
      ? `Serving ${siteName(only)} at ${server.url}/sites/${encodeURIComponent(siteName(only))}/docs`
      : `Serving every mapped site at ${server.url}/#token=${server.token}`,
  );
  out(`Calls need the header x-site-to-api-token: ${server.token}`);
  out("Or Authorization: Bearer <token> with a client token from graft mcp token create.");
  await waitForSignal();
  await server.close();
  return 0;
}

/** Learn (when not mapped yet) → model-free build → a standalone typed client in the repo. */
async function compileCommand(args: Args, map: Command | undefined): Promise<number> {
  const input = args.positional[0];
  if (!input) throw new Error("Usage: graft compile <url|site> [--out src/gen]");
  const site = siteName(input);
  let model = await loadModel(site);
  if (!model && !(await loadFlows(site)).exchanges.length) {
    if (!map) throw new Error(`${site} is not mapped. Map it first: graft map ${input}`);
    process.stderr.write(`Learning ${site}: use the page, recording stops when it goes quiet.\n`);
    const url = /^https?:\/\//.test(input) ? input : `https://${input}`;
    const code = await map.run({
      positional: [url],
      flags: { "until-idle": flag(args, "until-idle") ?? "15", "no-build": true },
    });
    if (code !== 0) return code;
  }
  if (!model || has(args, "rebuild")) model = (await rebuild(site)).model;
  const client = generateStandaloneClient(model);
  const dir = resolve(flag(args, "out") ?? join("src", "gen"));
  const base = site.replace(/[^\w.-]/g, "_");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${base}.ts`), client.source);
  await writeFile(join(dir, `${base}.d.ts`), client.declarations);
  process.stderr.write(
    `Wrote ${join(dir, `${base}.ts`)} and ${base}.d.ts (${model.operations.length} operations). ` +
      "It calls graft rest with GRAFT_TOKEN from graft mcp token create.\n",
  );
  out(
    client.firstRead
      ? `graft call ${site} ${client.firstRead} '{}'`
      : `graft_find {"ref":"site:${site}"}`,
  );
  return 0;
}

function waitForSignal(): Promise<void> {
  return new Promise((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
}

export function mcpCommands(map: Command | undefined): Command[] {
  return [
    {
      name: "mcp",
      group: "Browser",
      summary:
        "MCP server (stdio or HTTP), or add/list/remove the MCP servers Graft's chats can call",
      help: `Usage: graft mcp [site] [--surface code|full] [--memory]
       graft mcp --http [--port 4790] [--surface code|full] [--memory]
       graft mcp token create|list|revoke --name <client>
       graft mcp webmcp [site] [--tab <id>] [--shim]

Without a site: Graft for another agent. The default surface is five fixed tools (browser_code,
graft_find, graft_call, graft_resume, graft_run); --surface full lists every tool, one per mapped
operation too. --memory (same as --surface memory) is read-only: it lists only memory_lookup (open
tabs, history, bookmarks, downloads, top sites), memory_top and memory_saved_sites, with no tool
that opens, clicks, types or runs page code. With a site: that site's operations as MCP tools. --http serves Streamable HTTP
on 127.0.0.1 only; each client sends its own revocable token as Authorization: Bearer.

webmcp: a stdio MCP server over one tab (the active one, or --tab). It lists the WebMCP tools the
page registered with navigator.modelContext as page_<name>, and with a site that site's mapped
operations as site_<operation>; each tools/list reads the page again. Inputs are checked against
each tool's schema before they run. Reading changes nothing on the page; --shim adds the standard
navigator.modelContext to a page that has none, so tools it registers later can be called.

${MCP_SERVERS_HELP}`,
      run: mcpCommand,
    },
    {
      name: "rest",
      group: "Browser",
      summary: "local REST API for every mapped site, on 127.0.0.1, with client tokens",
      help: `Usage: graft rest [site] [--port <n>]

POST /sites/<site>/ops/<operationId> calls an operation as the user. Calls need the token it
prints (header x-site-to-api-token) or a client token from graft mcp token create (Authorization:
Bearer). Clients from graft compile call http://127.0.0.1:4791 by default: graft rest --port 4791.`,
      run: restCommand,
    },
    {
      name: "compile",
      group: "Browser",
      summary: "turn a site into a zero-dependency typed client in your repo",
      help: `Usage: graft compile <url|site> [--out src/gen] [--rebuild] [--until-idle <s>]

Learns the site when it is not mapped yet (you use the page while Graft records), builds it
with no model, and writes <site>.ts and <site>.d.ts: typed methods, async iterators for
paginated operations, and NOT_PROVEN for writes the page has not proven. The client calls
graft rest (--port 4791, or GRAFT_REST_URL) with GRAFT_TOKEN. Prints one runnable next line.`,
      run: (args) => compileCommand(args, map),
    },
  ];
}
