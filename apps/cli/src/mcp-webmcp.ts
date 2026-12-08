import { createInterface } from "node:readline";
import { loadModel, siteName } from "@browserkit/tools/site-to-api";
import { GraftClient } from "./client.js";
import { cellRunner, type CellRunner } from "./mcp-tap-browser.js";
import {
  installModelContextShim,
  readPageTools,
  runPageTool,
  type PageToolInfo,
} from "./webmcp-page.js";

// `graft mcp webmcp [site]`: a dynamic MCP server over one tab. Its tools are the WebMCP tools
// the page registered (navigator.modelContext), named page_<name>, plus, with a site, that
// site's mapped operations, named site_<operation>. tools/list reads the page again each time,
// so tools the page adds or drops show up without a restart. Every call runs in the browser:
// page tools through the page's own execute, site operations through siteMapper.call.

type Json = Record<string, unknown>;

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  items?: JsonSchema;
}

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  route: { kind: "page"; tool: string } | { kind: "site"; site: string; operation: string };
}

export interface BridgeOptions {
  site?: string;
  /** A tab id; the active tab when left out. */
  tab?: number;
  /** Add the standard WebMCP surface to a page that has none (opt-in; changes the page). */
  shim?: boolean;
  /** Where a site's mapped operations come from; the saved site model by default. */
  models?: typeof loadModel;
}

export interface Dropped {
  name: string;
  reason: string;
}

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const EMPTY: JsonSchema = { type: "object", properties: {} };

/** A page tool's definition, checked: a usable name and an object schema, or why not. */
export function checkPageTool(tool: {
  name: string;
  description: string;
  inputSchema?: string;
}): BridgeTool | Dropped {
  if (!NAME.test(tool.name)) return { name: tool.name, reason: "name is not a valid tool name" };
  let schema: JsonSchema = EMPTY;
  if (tool.inputSchema) {
    try {
      schema = JSON.parse(tool.inputSchema) as JsonSchema;
    } catch {
      return { name: tool.name, reason: "inputSchema is not JSON" };
    }
    if (!schema || typeof schema !== "object" || (schema.type ?? "object") !== "object")
      return { name: tool.name, reason: "inputSchema is not an object schema" };
  }
  return {
    name: `page_${tool.name}`,
    description: tool.description || `The page's own ${tool.name} tool.`,
    inputSchema: { ...schema, type: "object" },
    route: { kind: "page", tool: tool.name },
  };
}

const typeOf = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : Number.isInteger(value)
        ? "integer"
        : typeof value;

function matchesType(value: unknown, type: string | string[] | undefined): boolean {
  if (!type) return true;
  const actual = typeOf(value);
  return [type]
    .flat()
    .some((want) => want === actual || (want === "number" && actual === "integer"));
}

/** The input against the tool's schema: required fields, types and enums. Empty when it fits. */
export function validateInput(schema: JsonSchema, input: unknown, path = "input"): string[] {
  if (!matchesType(input, schema.type)) return [`${path} is ${typeOf(input)}, not ${schema.type}`];
  if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(input)))
    return [`${path} is not one of ${JSON.stringify(schema.enum)}`];
  const items = schema.items;
  if (Array.isArray(input) && items)
    return input.flatMap((item, index) => validateInput(items, item, `${path}[${index}]`));
  if (typeOf(input) !== "object") return [];
  const record = input as Json;
  const missing = (schema.required ?? [])
    .filter((key) => record[key] === undefined)
    .map((key) => `${path}.${key} is required`);
  const wrong = Object.entries(schema.properties ?? {})
    .filter(([key]) => record[key] !== undefined)
    .flatMap(([key, child]) => validateInput(child, record[key], `${path}.${key}`));
  return [...missing, ...wrong];
}

export class WebMcpBridge {
  private tools: BridgeTool[] = [];
  dropped: Dropped[] = [];

  constructor(
    private readonly run: CellRunner,
    private readonly options: BridgeOptions = {},
  ) {}

  private tabExpr(): string {
    return this.options.tab === undefined
      ? "await browser.activeTab()"
      : `await browser.tab(${Number(this.options.tab)})`;
  }

  private evaluate(fn: (...args: never[]) => unknown, arg?: unknown): Promise<unknown> {
    const call = `const p = ${this.tabExpr()}; return await p.evaluate(${fn.toString()}, ${JSON.stringify(arg ?? null)});`;
    return this.run(call, 30_000);
  }

  async list(): Promise<BridgeTool[]> {
    if (this.options.shim) await this.evaluate(installModelContextShim);
    const read = (await this.evaluate(readPageTools)) as { tools?: unknown[] } | undefined;
    const checked = (read?.tools ?? []).map((tool) => checkPageTool(tool as PageToolInfo));
    this.dropped = checked.filter((item): item is Dropped => "reason" in item);
    const page = checked.filter((item): item is BridgeTool => "route" in item);
    this.tools = [...page, ...(await this.siteTools())];
    return this.tools;
  }

  private async siteTools(): Promise<BridgeTool[]> {
    if (!this.options.site) return [];
    const site = siteName(this.options.site);
    const model = await (this.options.models ?? loadModel)(site);
    return (model?.operations ?? [])
      .filter((operation) => operation.role !== "auth")
      .map((operation) => ({
        name: `site_${operation.id}`.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64),
        description:
          operation.summary ?? operation.description ?? `${operation.method} ${operation.path}`,
        inputSchema: siteSchema(operation.params, operation.requestBody?.schema),
        route: { kind: "site", site, operation: operation.id },
      }));
  }

  async call(name: string, input: Json): Promise<Json> {
    const tool =
      this.tools.find((item) => item.name === name) ??
      (await this.list()).find((item) => item.name === name);
    if (!tool) return failure(`UNKNOWN_TOOL: ${name}`);
    const problems = validateInput(tool.inputSchema, input);
    if (problems.length) return failure(`INVALID_INPUT: ${problems.join("; ")}`);
    try {
      const value =
        tool.route.kind === "page"
          ? await this.evaluate(runPageTool, {
              name: tool.route.tool,
              input: JSON.stringify(input),
            })
          : await this.run(
              `return await siteMapper.call(${JSON.stringify(tool.route.site)}, ${JSON.stringify(tool.route.operation)}, ${JSON.stringify(input)});`,
              120_000,
            );
      return {
        content: [
          { type: "text", text: typeof value === "string" ? value : JSON.stringify(value) },
        ],
      };
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  }
}

function siteSchema(
  params: { name: string; required?: boolean; schema?: unknown }[],
  body: unknown,
): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const param of params) properties[param.name] = (param.schema as JsonSchema) ?? {};
  if (body) properties.body = body as JsonSchema;
  const required = params.filter((param) => param.required).map((param) => param.name);
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

const failure = (message: string): Json => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

/** One JSON-RPC request; undefined for a notification. */
export async function handleWebMcp(bridge: WebMcpBridge, message: Json): Promise<Json | undefined> {
  if (message.id === undefined) return undefined;
  const params = (message.params ?? {}) as Json;
  const reply = (result: Json) => ({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: String(params.protocolVersion ?? "2025-06-18"),
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "graft-webmcp", version: "0.1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: (await bridge.list()).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });
    case "tools/call":
      return reply(await bridge.call(String(params.name), (params.arguments ?? {}) as Json));
    default:
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `Unknown method ${String(message.method)}` },
      };
  }
}

export async function runWebMcpServer(options: BridgeOptions): Promise<void> {
  let client: Promise<GraftClient> | undefined;
  const graft = () => (client ??= GraftClient.connect());
  const bridge = new WebMcpBridge(cellRunner(graft, "mcp-webmcp"), options);
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      continue;
    }
    const answer = await handleWebMcp(bridge, message).catch((error: unknown) => ({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    }));
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
  if (client) (await client).close();
}
