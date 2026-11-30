// Offline regression checks for a site's generated client and extractors. `testSavedHttp` replays
// a recorded HTTP session into the client through an offline fetch; `testSavedDom` runs an
// extractor over a saved page snapshot. Neither starts Chrome or touches the network: the global
// fetch throws for the duration of a check.
//
// Evidence rules: only a whole recorded body counts. A truncated, masked or pending body makes the
// check `not_checked`, never `passed`. A request the recording does not hold is also
// `not_checked` (missing traffic is not proof of anything). Service-worker copies of an exchange
// are skipped, bodies are picked by time then record id, and values are compared parsed, not as
// text.

export type SavedStatus = "passed" | "failed" | "not_checked";
export type BodyState = "whole" | "truncated" | "masked" | "pending";

export interface SavedExchange {
  id?: string;
  /** Milliseconds since the recording began, or an epoch time; only the order matters. */
  time?: number;
  method?: string;
  url: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  bodyState?: BodyState;
  fromServiceWorker?: boolean;
}

export interface SavedMismatch {
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface SavedResult {
  name: string;
  status: SavedStatus;
  reason?: string;
  mismatches?: SavedMismatch[];
}

export type OfflineFetch = (input: string | URL, init?: { method?: string }) => Promise<Response>;

export interface SavedHttpCase {
  name: string;
  exchanges: readonly SavedExchange[];
  expect: unknown;
  run: (fetch: OfflineFetch) => unknown;
}

export interface SavedDomCase {
  name: string;
  html: string;
  /** Accessibility snapshot saved alongside the HTML, when the extractor reads it. */
  aria?: unknown;
  expect: unknown;
  extract: (html: string, aria?: unknown) => unknown;
}

class NotChecked extends Error {}

/** Replays one recorded session into the client and compares what it returns. */
export async function testSavedHttp(test: SavedHttpCase): Promise<SavedResult> {
  const queue = orderedExchanges(test.exchanges);
  const offline: OfflineFetch = (input, init) =>
    Promise.resolve(answer(queue, String(input), (init?.method ?? "GET").toUpperCase()));
  return checked(test.name, test.expect, () => test.run(offline));
}

/** Runs an extractor over a saved page snapshot and compares what it returns. */
export async function testSavedDom(test: SavedDomCase): Promise<SavedResult> {
  if (!test.html.trim())
    return { name: test.name, status: "not_checked", reason: "empty snapshot" };
  return checked(test.name, test.expect, () => test.extract(test.html, test.aria));
}

async function checked(name: string, expect: unknown, run: () => unknown): Promise<SavedResult> {
  let actual: unknown;
  try {
    actual = await withoutNetwork(run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof NotChecked) return { name, status: "not_checked", reason };
    return { name, status: "failed", reason };
  }
  const mismatches = compare(parsed(expect), parsed(actual), "$");
  return mismatches.length
    ? { name, status: "failed", reason: `${mismatches.length} value(s) differ`, mismatches }
    : { name, status: "passed" };
}

async function withoutNetwork<T>(run: () => T): Promise<Awaited<T>> {
  const original = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error("NETWORK_REFUSED: saved tests run offline"));
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function orderedExchanges(exchanges: readonly SavedExchange[]): SavedExchange[] {
  return exchanges
    .filter((exchange) => !exchange.fromServiceWorker)
    .map((exchange, index) => ({ exchange, index }))
    .sort(
      (a, b) =>
        (a.exchange.time ?? 0) - (b.exchange.time ?? 0) ||
        (a.exchange.id ?? "").localeCompare(b.exchange.id ?? "") ||
        a.index - b.index,
    )
    .map((entry) => entry.exchange);
}

function answer(queue: SavedExchange[], url: string, method: string): Response {
  const index = queue.findIndex(
    (exchange) => exchange.url === url && (exchange.method ?? "GET").toUpperCase() === method,
  );
  if (index < 0) throw new NotChecked(`no recorded exchange for ${method} ${url}`);
  const [exchange] = queue.splice(index, 1) as [SavedExchange];
  const state = exchange.bodyState ?? "whole";
  if (state !== "whole" || exchange.body === undefined)
    throw new NotChecked(`recorded body for ${method} ${url} is ${state}`);
  return new Response(exchange.body, {
    status: exchange.status ?? 200,
    headers: exchange.headers ?? {},
  });
}

/** A JSON string is compared by the value it holds, not its spelling. */
function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function compare(expected: unknown, actual: unknown, path: string): SavedMismatch[] {
  if (Object.is(expected, actual)) return [];
  if (Array.isArray(expected) && Array.isArray(actual))
    return compareArrays(expected, actual, path);
  if (isRecord(expected) && isRecord(actual)) return compareRecords(expected, actual, path);
  return [{ path, expected, actual }];
}

function compareArrays(expected: unknown[], actual: unknown[], path: string): SavedMismatch[] {
  if (expected.length !== actual.length)
    return [{ path: `${path}.length`, expected: expected.length, actual: actual.length }];
  return expected.flatMap((item, index) => compare(item, actual[index], `${path}[${index}]`));
}

function compareRecords(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  path: string,
): SavedMismatch[] {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].flatMap((key) => compare(expected[key], actual[key], `${path}.${key}`));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
