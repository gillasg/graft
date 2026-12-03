import { isPlaceholderName } from "../sealed.js";
import type { Exchange, Frame, Initiator, SseMessage } from "../types.js";

// HAR 1.2 from any tool (DevTools, proxies, browserkit), plus the private
// fields the recorders add: _resourceType, _initiator, _webSocketMessages, _eventSourceMessages.

type HarHeader = { name: string; value: string };
interface HarEntry {
  startedDateTime?: string;
  _resourceType?: string;
  _initiator?: Initiator;
  _webSocketMessages?: {
    type?: string;
    direction?: string;
    time?: number;
    at?: number;
    opcode?: number;
    data: string;
  }[];
  _eventSourceMessages?: SseMessage[];
  /** The page action that caused the request (recorders that know it set this). */
  _step?: string;
  _provenance?: unknown;
  request: {
    method: string;
    url: string;
    headers?: HarHeader[];
    /** HAR viewers list request cookies beside the headers; only the names are read here. */
    cookies?: HarHeader[];
    postData?: { text?: string; params?: { name: string; value?: string }[]; mimeType?: string };
  };
  response: {
    status: number;
    headers?: HarHeader[];
    content?: { mimeType?: string; text?: string; encoding?: string };
  };
  pageref?: string;
}

/** Joins a repeated header, keeping one copy of a value already present (early and late captures). */
export function joinHeader(old: string | undefined, value: string, key: string): string {
  if (old === undefined || key === "cookie") return value;
  return old.split(", ").includes(value) ? old : `${old}, ${value}`;
}

export function headerMap(headers: HarHeader[] | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const { name, value } of headers ?? []) {
    if (name.startsWith(":")) continue;
    const key = name.toLowerCase();
    map[key] = joinHeader(map[key], value, key);
  }
  return map;
}

function requestBody(entry: HarEntry): string | undefined {
  const post = entry.request.postData;
  if (!post) return undefined;
  if (post.text !== undefined) return post.text;
  if (post.params)
    return new URLSearchParams(post.params.map((p) => [p.name, p.value ?? ""])).toString();
  return undefined;
}

/** Cookie names from a HAR entry, never their values: a sealed or redacted name is dropped. */
function cookieNames(entry: HarEntry): string[] | undefined {
  const listed = (entry.request.cookies ?? [])
    .map((cookie) => (typeof cookie?.name === "string" ? cookie.name.trim() : ""))
    .filter((name) => name !== "" && !isPlaceholderName(name));
  if (!listed.length) return undefined;
  return [...new Set(listed)];
}

function frames(entry: HarEntry): Frame[] | undefined {
  const raw = entry._webSocketMessages;
  if (!raw) return undefined;
  return raw.map((frame) => ({
    direction: frame.direction === "sent" || frame.type === "send" ? "sent" : "received",
    at: frame.at ?? (frame.time ?? 0) * 1000,
    opcode: frame.opcode ?? 1,
    data: frame.data,
  }));
}

function resourceType(entry: HarEntry): string | undefined {
  const type = entry._resourceType?.toLowerCase();
  if (type) return type;
  if (entry._webSocketMessages) return "websocket";
  return undefined;
}

function withStep(exchange: Exchange, entry: HarEntry, titles: Map<string, string>): Exchange {
  const title = entry.pageref ? titles.get(entry.pageref) : undefined;
  if (title) exchange.pageTitle = title.slice(0, 200);
  if (typeof entry._step === "string" && entry._step) exchange.step = entry._step.slice(0, 200);
  return exchange;
}

const PROVENANCE_TAG = /^(meta|cookie|storage|response):.{1,400}$/;

/** Provenance tags only: a value that is not a tag is never kept. */
function provenanceOf(raw: unknown): Record<string, string> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags = raw
    .map((item) => [(item as { for?: unknown })?.for, (item as { from?: unknown })?.from])
    .filter(
      (pair): pair is [string, string] =>
        typeof pair[0] === "string" && typeof pair[1] === "string" && PROVENANCE_TAG.test(pair[1]),
    );
  return tags.length ? Object.fromEntries(tags) : undefined;
}

/** Who sent the request, and where its secret headers came from. */
function withOrigin(exchange: Exchange, entry: HarEntry): void {
  if (entry._initiator) exchange.initiator = entry._initiator;
  const provenance = provenanceOf(entry._provenance);
  if (provenance) exchange.provenance = provenance;
}

export function fromHar(har: unknown, source: string): Exchange[] {
  const log = (har as { log?: { entries?: HarEntry[]; pages?: { id?: string; title?: string }[] } })
    ?.log;
  const entries = (log?.entries ?? []) as HarEntry[];
  const titles = new Map<string, string>();
  for (const page of log?.pages ?? [])
    if (page.id && typeof page.title === "string" && page.title) titles.set(page.id, page.title);
  return entries.map((entry, index) => {
    const content = entry.response.content ?? {};
    const exchange: Exchange = {
      id: `${source}#${index}`,
      source,
      startedAt: entry.startedDateTime ? Date.parse(entry.startedDateTime) : index,
      method: entry.request.method.toUpperCase(),
      url: entry.request.url,
      requestHeaders: headerMap(entry.request.headers),
      status: entry.response.status,
      responseHeaders: headerMap(entry.response.headers),
    };
    const type = resourceType(entry);
    if (type) exchange.resourceType = type;
    const cookieNamesForRequest = cookieNames(entry);
    if (cookieNamesForRequest) exchange.requestCookies = cookieNamesForRequest;
    const body = requestBody(entry);
    if (body !== undefined) exchange.requestBody = body;
    if (content.mimeType) exchange.responseMime = content.mimeType;
    if (content.text !== undefined) {
      exchange.responseBody = content.text;
      if (content.encoding === "base64") exchange.responseBase64 = true;
    }
    withOrigin(exchange, entry);
    const wsFrames = frames(entry);
    if (wsFrames) exchange.frames = wsFrames;
    if (entry._eventSourceMessages) exchange.messages = entry._eventSourceMessages;
    const referer = exchange.requestHeaders.referer;
    if (referer) exchange.pageUrl = referer;
    return withStep(exchange, entry, titles);
  });
}

/** Decodes a base64 body that is really text (JSON or HTML), leaving binary bodies alone. */
export function decodeBodies(exchanges: Exchange[]): Exchange[] {
  for (const exchange of exchanges) {
    if (!exchange.responseBase64 || exchange.responseBody === undefined) continue;
    if (!/json|text|html|xml|javascript|graphql/i.test(exchange.responseMime ?? "")) continue;
    exchange.responseBody = Buffer.from(exchange.responseBody, "base64").toString("utf8");
    delete exchange.responseBase64;
  }
  return exchanges;
}
