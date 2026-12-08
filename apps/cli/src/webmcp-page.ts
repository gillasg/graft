// Page-side WebMCP: functions that run inside a tab through page.evaluate, so each one is
// self-contained (no imports, no module state). They read the tools a page registered with
// navigator.modelContext (registerTool / provideContext) through the standard testing surface,
// navigator.modelContextTesting (listTools / executeTool).
//
// Reading defines nothing on the page: a page that never used WebMCP looks exactly as before.
// installModelContextShim is opt-in (graft mcp webmcp --shim). On a page with no WebMCP it adds
// navigator.modelContext and navigator.modelContextTesting with the standard names and nothing
// else, so tools the page registers after that can be listed and run.

/** A tool as the page described it; inputSchema stays the page's own JSON text. */
export interface PageToolInfo {
  name: string;
  description: string;
  inputSchema?: string;
}

export interface PageToolsRead {
  /** navigator.modelContext exists on the page. */
  webmcp: boolean;
  /** A listing surface exists, so tools can be listed and run. */
  listable: boolean;
  tools: PageToolInfo[];
  url: string;
}

interface TestingSurface {
  listTools: () => unknown;
  executeTool: (name: string, input: string) => unknown;
}

export async function readPageTools(): Promise<PageToolsRead> {
  const nav = globalThis.navigator as unknown as Record<string, unknown> | undefined;
  const testing = nav?.modelContextTesting as Partial<TestingSurface> | undefined;
  const url = String((globalThis as { location?: { href?: string } }).location?.href ?? "");
  const webmcp = Boolean(nav && "modelContext" in nav);
  if (!testing || typeof testing.listTools !== "function")
    return { webmcp, listable: false, tools: [], url };
  const listed = await testing.listTools();
  const tools = (Array.isArray(listed) ? listed : []).map((tool: Record<string, unknown>) => ({
    name: String(tool.name ?? ""),
    description: String(tool.description ?? ""),
    ...(tool.inputSchema === undefined
      ? {}
      : {
          inputSchema:
            typeof tool.inputSchema === "string"
              ? tool.inputSchema
              : JSON.stringify(tool.inputSchema),
        }),
  }));
  return { webmcp, listable: true, tools, url };
}

export async function runPageTool(arg: { name: string; input: string }): Promise<unknown> {
  const nav = globalThis.navigator as unknown as Record<string, unknown> | undefined;
  const testing = nav?.modelContextTesting as Partial<TestingSurface> | undefined;
  if (!testing || typeof testing.executeTool !== "function")
    throw new Error("WEBMCP_UNAVAILABLE: this page has no WebMCP tools to run");
  return testing.executeTool(arg.name, arg.input);
}

/** Opt-in: the standard surface on a page that lacks it. Returns what it added. */
export function installModelContextShim(): { added: string[] } {
  const nav = globalThis.navigator as unknown as Record<string, unknown>;
  const added: string[] = [];
  const tools = new Map<string, Record<string, unknown>>();
  const define = (key: string, value: unknown) => {
    if (key in nav) return;
    Object.defineProperty(nav, key, { value, configurable: true, enumerable: false });
    added.push(key);
  };
  const register = (tool: Record<string, unknown>) => {
    if (!tool || typeof tool.name !== "string" || typeof tool.execute !== "function")
      throw new TypeError("A tool needs a name and an execute function");
    tools.set(tool.name, tool);
  };
  define("modelContext", {
    registerTool: register,
    unregisterTool: (name: string) => void tools.delete(name),
    provideContext: (context: { tools?: Record<string, unknown>[] }) => {
      tools.clear();
      for (const tool of context?.tools ?? []) register(tool);
    },
    clearContext: () => tools.clear(),
  });
  define("modelContextTesting", {
    listTools: () =>
      [...tools.values()].map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: JSON.stringify(tool.inputSchema ?? { type: "object", properties: {} }),
      })),
    executeTool: async (name: string, input: string) => {
      const tool = tools.get(name);
      if (!tool) throw new Error(`No tool named ${name}`);
      const execute = tool.execute as (input: unknown, client: unknown) => unknown;
      return JSON.stringify(await execute(JSON.parse(input || "{}"), {}));
    },
  });
  return { added };
}
