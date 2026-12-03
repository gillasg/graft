// The data model shared by every stage: recorded exchanges in, a site model out.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** A JSON Schema (2020-12 subset) as emitted into OpenAPI 3.1. */
export type JsonSchema = { [key: string]: unknown };

export interface Initiator {
  type: string;
  url?: string;
  stack?: { url: string; functionName: string; line: number }[];
}

export interface Frame {
  direction: "sent" | "received";
  at: number;
  opcode?: number;
  data: string;
}

export interface SseMessage {
  at: number;
  event: string;
  data: string;
}

/** One recorded request and its response, normalised from HAR, mitmproxy or a live capture. */
export interface Exchange {
  id: string;
  /** Which capture file or flow it came from. */
  source: string;
  startedAt: number;
  method: string;
  url: string;
  /** Lower-case resource type when the recorder knew it: xhr, fetch, document, websocket… */
  resourceType?: string;
  /** Header names are lower-case. */
  requestHeaders: Record<string, string>;
  /** Cookie names the request sent, when the capture listed them (values are never kept). */
  requestCookies?: string[];
  requestBody?: string;
  status: number;
  responseHeaders: Record<string, string>;
  responseMime?: string;
  responseBody?: string;
  responseBase64?: boolean;
  initiator?: Initiator;
  /**
   * Where the recorder found each secret request header's raw value (`meta:csrf`,
   * `cookie:sid`, `storage:token`, `response:<url>#<pointer>`). Only the tag, never the value.
   */
  provenance?: Record<string, string>;
  frames?: Frame[];
  messages?: SseMessage[];
  /** The page that made the request, when known. */
  pageUrl?: string;
  /** The title of that page (HAR pages[].title), so a slug taken from it becomes a slot. */
  pageTitle?: string;
  /** What was done on the page just before the request ('click "Remove"'), when recorded. */
  step?: string;
}

export type Category = "api" | "document" | "channel" | "auth";

/**
 * What an operation is *for*, in words an app understands, so it can find "a search" on a site it
 * has never seen instead of hardcoding one site's operation ids.
 */
export type Capability = "search" | "list" | "detail" | "price" | "availability";

export interface Param {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required: boolean;
  schema: JsonSchema;
  /** Protocol plumbing or a minted value that was the same in every sample: never an input. */
  constant?: string;
  /** What the site sent every time for an optional input: replayed when the caller passes none. */
  default?: string;
  /** Values the client makes up itself: fresh ones are generated on every call. */
  generated?: "uuid" | "timestamp-ms" | "timestamp-s" | "nonce";
  /**
   * A value the site supplies, never the caller: a signature its JavaScript builds (`signer`), or
   * a sign-in header taken from the session (`session`). It is hidden from listings, tool inputs,
   * the spec and the typed client, and filled in the page.
   */
  derived?: "signer" | "session";
  /** A persisted GraphQL query hash in the path: replayed, and rotated by the bundle heal. */
  persistedHash?: true;
  examples?: string[];
}

export interface GraphqlVariable {
  name: string;
  /** Sent in every recording. */
  required: boolean;
  schema: JsonSchema;
  /** The same value in every recording (two or more): replay fills it in. */
  constant?: unknown;
  examples?: unknown[];
}

export interface Dependency {
  /** Where the value goes: `path:productId`, `query:cursor`, `body:/items/0/id`, `header:x-csrf-token`. */
  target: string;
  /** Where it came from: an earlier operation's response, a cookie, a page's meta tag… */
  source:
    | { kind: "response"; operationId: string; pointer: string }
    | { kind: "response-header"; operationId: string; header: string }
    | { kind: "cookie"; name: string }
    | { kind: "meta"; name: string; page: string }
    | { kind: "input"; name: string; page: string }
    | { kind: "script"; name: string; page: string }
    | { kind: "storage"; storage: "localStorage" | "sessionStorage"; key: string; pointer?: string }
    | { kind: "generated"; generator: "uuid" | "timestamp-ms" | "timestamp-s" | "nonce" };
  /** Share of samples where the value was traced to this source. */
  confidence: number;
}

export interface Pagination {
  style: "cursor" | "offset" | "page" | "link";
  /** The request parameter that moves to the next page (`body:/variables/after` for bodies). */
  param?: string;
  limitParam?: string;
  /** JSON pointer to the next cursor, next link, or "has more" flag in the response. */
  nextPointer?: string;
  /** `header:link` when the next link comes in a Link header. */
  nextHeader?: string;
  hasMorePointer?: string;
  totalPointer?: string;
  itemsPointer?: string;
}

export interface Signing {
  headers: string[];
  query: string[];
  /** Values the page makes fresh for every call: replay must get new ones, never reuse a recorded one. */
  tokens?: { in: "header" | "query"; param: string }[];
  /**
   * The script frame that built the request, to find the signing code. `module` is the script's
   * path with content hashes stripped (`signer.a1b2c3d4.js` → `signer.js`), so it still names the
   * signer after the bundle is rebuilt; `url` and `line` point at the recorded build.
   */
  initiator?: { url: string; functionName: string; line: number; module?: string };
  /** Make calls through the page's own XMLHttpRequest (its hooks sign them) or its fetch. */
  via: "fetch" | "xhr";
}

export interface Sample {
  url: string;
  method: string;
  status: number;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  pageUrl?: string;
}

export interface Operation {
  id: string;
  summary?: string;
  description?: string;
  method: string;
  origin: string;
  /** Path template, e.g. /api/products/{productId}. */
  path: string;
  kind: "rest" | "graphql" | "jsonrpc" | "action";
  /** What tells this operation apart from others on the same path. */
  match?: {
    graphql?: { operationName?: string; hash?: string };
    rpcMethod?: string;
    field?: { in: "query" | "body"; name: string; value: string };
  };
  graphql?: {
    query?: string;
    hash?: string;
    operationName?: string;
    variablesPath: string;
    /** The query's first root field, naming an anonymous operation (`{ viewer { … } }`). */
    field?: string;
    /** `extensions` (persisted query hash and version) when it was the same in every recording. */
    extensions?: Record<string, unknown>;
    /** The operation's variables: what the caller passes, and values that never changed. */
    variables?: GraphqlVariable[];
  };
  params: Param[];
  requestBody?: {
    mime: string;
    schema: JsonSchema;
    form?: boolean;
    /** Top-level fields that had the same value in every recorded body; replay fills them in. */
    constants?: Record<string, string | number | boolean>;
    /** Top-level fields the caller may set, with the value every recording sent. */
    defaults?: Record<string, string | number | boolean>;
  };
  responses: Record<string, { mime: string; schema?: JsonSchema }>;
  /** MCP `outputSchema` (object root) for what the operation answers; optional, inferred. */
  outputSchema?: JsonSchema;
  role: "read" | "action" | "auth";
  /** Set only when an override names it. Otherwise callers infer it from the method and text. */
  effect?: "read" | "write" | "irreversible";
  security: string[];
  pagination?: Pagination;
  dependencies: Dependency[];
  signing?: Signing;
  /** What an app can use this operation for (search, list, detail, price, availability). */
  capabilities?: Capability[];
  /**
   * Response pointers whose values are minted for one call and expire: stream tickets, signed
   * URLs, upload tokens. A caller must ask again rather than reuse what it stored.
   */
  volatile?: string[];
  confidence: number;
  bucket: "high" | "medium" | "low";
  flags: string[];
  sampleCount: number;
  sources: string[];
  /** Pages the operation was called from: re-recording starts there. */
  pageUrls: string[];
  /** What was done on the page that sent it ('click "Remove from Watch later"'), most common first. */
  steps?: string[];
  samples: Sample[];
}

export interface PageField {
  name: string;
  selector: string;
  type?: "text" | "html" | "attr" | "number" | "list";
  attr?: string;
}

/** A server-rendered page treated as an endpoint: its embedded data, or fields read with CSS. */
export interface PageEndpoint {
  id: string;
  origin: string;
  path: string;
  params: Param[];
  /** Which embedded data sources the page carries. */
  embedded: ("next" | "nuxt" | "apollo" | "redux" | "jsonld" | "json-script")[];
  schema?: JsonSchema;
  extractor?: { baseSelector?: string; fields: PageField[] };
  sampleCount: number;
  samples: string[];
}

export interface ChannelMessage {
  name: string;
  direction: "send" | "receive";
  schema?: JsonSchema;
  count: number;
}

/** A WebSocket or server-sent events stream. */
export interface Channel {
  id: string;
  kind: "websocket" | "sse";
  url: string;
  messages: ChannelMessage[];
}

export interface SecurityScheme {
  name: string;
  type: "cookie" | "bearer" | "basic" | "apiKey" | "csrf";
  in?: "header" | "query" | "cookie";
  /** Header, query or cookie name. */
  key?: string;
  bearerFormat?: string;
  /** Where the runtime finds the value. */
  source?:
    | { kind: "cookie"; name: string }
    | { kind: "meta"; name: string }
    | { kind: "hidden-input"; name: string; selector: string }
    | { kind: "inline-script"; name: string }
    | { kind: "response"; operationId: string; pointer: string }
    | { kind: "storage"; storage: "localStorage" | "sessionStorage"; key: string; pointer?: string }
    | { kind: "constant"; value: string };
  /** The operation that renews the token, and where the new one is in its response. */
  refresh?: { operationId: string; pointer: string };
  origins: string[];
}

export interface NoiseReport {
  url: string;
  reason: string;
  count: number;
}

export interface SiteModel {
  version: 1;
  /** The inference rules that built it (INFERENCE_VERSION); older models rebuild from flows. */
  inferenceVersion?: number;
  site: string;
  title: string;
  generatedAt: string;
  origins: string[];
  security: SecurityScheme[];
  operations: Operation[];
  pages: PageEndpoint[];
  channels: Channel[];
  components: Record<string, JsonSchema>;
  noise: NoiseReport[];
  stats: { exchanges: number; kept: number; captures: string[] };
}

/** Hand edits that survive rebuilds. */
export interface Overrides {
  /** Path templates to force, e.g. "/api/items/{itemId}" or "https://cdn.example.com/v2/{slug}". */
  templates?: string[];
  /** Rename operations: generated id → new id. */
  names?: Record<string, string>;
  /** Say what an operation is for, when the guess is wrong: search, list, detail, price, availability. */
  capabilities?: Record<string, Capability[]>;
  /** read, write or irreversible. Wins over the guess from the method and the text. */
  effects?: Record<string, "read" | "write" | "irreversible">;
  descriptions?: Record<string, string>;
  /** URL regexes to drop as noise. */
  noise?: string[];
  include?: string[];
  exclude?: string[];
  origins?: string[];
  redact?: { headers?: string[]; keys?: string[]; patterns?: string[] };
  /** CSS extractors that turn HTML pages into typed endpoints. */
  pages?: { id: string; url: string; baseSelector?: string; fields: PageField[] }[];
  /** In-page code that makes a signed call: `async (request) => ({ status, json })`. */
  signers?: Record<string, string>;
  /** Operations to drop entirely. */
  drop?: string[];
  /** Multi-step actions: one named call that runs several operations in order (runtime/actions.ts). */
  actions?: Record<
    string,
    { description?: string; steps: { operation: string; params?: Record<string, unknown> }[] }
  >;
}
