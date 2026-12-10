import { listSites } from "@browserkit/tools/site-to-api";
import { CODE_SURFACE_TOOLS, LEGACY_SURFACE_TOOLS } from "./mcp-code-mode.js";

// `graft mcp --memory`: a read-only server over what the user has open and where they have been.
// Open tabs, history, bookmarks, downloads, new-tab top sites and the user's mapped (saved) sites;
// no tool here opens, clicks, types, evaluates page code or changes anything. Each browser read is
// a fixed browser_code cell built from JSON-encoded arguments, so no caller text runs as code.

type Json = Record<string, unknown>;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const SOURCES = ["tabs", "history", "bookmarks", "downloads", "topSites"];
const SINCE = { type: ["string", "number"], description: "ms or an ISO time" };

export const MEMORY_TOOLS = [
  {
    name: "memory_lookup",
    description:
      "Search the user's open tabs, history, bookmarks, downloads and new-tab top sites in one call. Sources whose permission is not granted are skipped and named in `missing` with a hint.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 300 },
        sources: { type: "array", items: { enum: SOURCES } },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        since: SINCE,
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "memory_top",
    description:
      "Rank the sites (by: site) or site sections (by: path) the user visits most, from history.",
    inputSchema: {
      type: "object",
      properties: {
        by: { enum: ["site", "path"] },
        match: { type: "string", maxLength: 200 },
        days: { type: "integer", minimum: 1, maximum: 3650 },
        since: SINCE,
        until: SINCE,
        max: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "memory_saved_sites",
    description:
      "The sites the user has mapped in Graft (saved sites), optionally filtered by text.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: 200 } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

/** The surfaces with a fixed tool list (every surface but `full`). */
export const FIXED_SURFACES = {
  code: CODE_SURFACE_TOOLS,
  five: LEGACY_SURFACE_TOOLS,
  memory: MEMORY_TOOLS,
};

export const MEMORY_TOOL_NAMES = new Set(MEMORY_TOOLS.map((tool) => tool.name));

/** Only the listed keys, so a caller cannot slip options the schema leaves out into the cell. */
function pick(args: Json, keys: string[]): Json {
  const picked: Json = {};
  for (const key of keys) if (args[key] !== undefined) picked[key] = args[key];
  return picked;
}

/** The fixed browser_code cell for a browser read; undefined for a tool that needs no browser. */
export function memoryCode(name: string, args: Json = {}): string | undefined {
  if (name === "memory_lookup") {
    const options = { sources: "all", ...pick(args, ["sources", "limit", "since"]) };
    const query = typeof args.query === "string" ? args.query : "";
    return `return await browser.context(${JSON.stringify(query)}, ${JSON.stringify(options)});`;
  }
  if (name === "memory_top") {
    const options = pick(args, ["by", "match", "days", "since", "until", "max"]);
    return `return await browser.history.top(${JSON.stringify(options)});`;
  }
  return undefined;
}

/** Mapped sites matching the query, from the local registry; no browser needed. */
export async function savedSites(args: Json = {}): Promise<unknown> {
  const text = typeof args.query === "string" ? args.query.toLowerCase() : "";
  const sites = await listSites().catch(() => []);
  return sites.filter((entry) => !text || JSON.stringify(entry).toLowerCase().includes(text));
}

/** Runs one memory tool; anything not on the read-only list is refused. */
export async function memoryCall(
  name: string,
  args: Json,
  runCell: (code: string) => Promise<unknown>,
): Promise<unknown> {
  if (!MEMORY_TOOL_NAMES.has(name))
    return {
      content: [
        { type: "text", text: `${name} is not available: graft mcp --memory is read-only` },
      ],
      isError: true,
    };
  if (name === "memory_saved_sites")
    return { content: [{ type: "text", text: JSON.stringify(await savedSites(args), null, 2) }] };
  return runCell(memoryCode(name, args) as string);
}
