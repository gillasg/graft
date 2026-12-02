// Selective reads of large JSON, such as a page's embedded state or a captured response. A caller
// names the paths it wants and a byte budget; only those values come back, so a blob of megabytes
// never crosses the bridge into the daemon or the model's context.
//
// `selectJson(input, select, options?)` takes a value already in memory, or the text of one, and
// returns `{values, bytes, truncated, missing}`:
//
// - A path is a string of dot and bracket keys (`"props.items[0].title"`, `"a.*.id"`) or a list of
//   keys. `*` matches every item of an array or every value of an object. An array's items are
//   keyed by their index.
// - A selection is a path, or `{path, limit?, fields?}`. `fields` maps output names to paths
//   inside each match; a missing field is `null`. `limit` caps the matches a selection returns.
// - `options.maxBytes` (default 200,000) bounds the JSON text of what comes back. Values that do
//   not fit are dropped from the end and `truncated` is true.
// - A value whose path matches nothing is listed in `missing` with an empty array.
// - A cycle or a value JSON cannot hold (a function, a symbol, a bigint) never throws: a cycle
//   becomes "[Circular]", a bigint its decimal string, the rest null.
//
// The helpers below are self-contained and are embedded together by `selectJsonSource()`, so page
// code slices inside the tab with the same implementation the daemon uses.

export type JsonPath = string | readonly (string | number)[];

export interface JsonSelection {
  path: JsonPath;
  /** Most matches to return for this selection (1 to 500). */
  limit?: number;
  /** Output names mapped to paths inside each match. */
  fields?: Readonly<Record<string, JsonPath>>;
}

export type JsonSelect = Readonly<Record<string, JsonPath | JsonSelection>>;

export interface SelectJsonOptions {
  /** The most JSON text to return (default 200,000 characters). */
  maxBytes?: number;
  /** Percent-decode string input before parsing it. */
  decode?: "uri";
}

export interface SelectJsonResult {
  values: Record<string, unknown[]>;
  /** UTF-8 bytes of the JSON text this result serialises to. */
  bytes: number;
  /** A budget or a match limit dropped part of the answer. */
  truncated: boolean;
  /** Selections whose path matched nothing. */
  missing: string[];
}

export const DEFAULT_MAX_BYTES = 200_000;

/** "a.b[0]['c']" and "a.b.0.c" all name the same keys. */
export function jsonSegments(path: JsonPath): string[] {
  if (Array.isArray(path)) return path.map((part) => String(part));
  const text = String(path).trim();
  if (text === "") return [];
  return text
    .replace(/\[/g, ".")
    .replace(/\]/g, "")
    .split(".")
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ""))
    .filter((part) => part !== "");
}

/** A value JSON can hold directly, or undefined when it needs walking. */
export function jsonLiteral(value: unknown): { value: unknown } | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return { value };
  if (typeof value === "number") return { value: Number.isFinite(value) ? value : null };
  if (typeof value === "bigint") return { value: value.toString() };
  return undefined;
}

/** A cycle or a value JSON cannot hold is replaced, never followed. */
export function jsonPlain(
  value: unknown,
  seen: readonly object[],
  depth: number,
  maxItems = 500,
): unknown {
  const literal = jsonLiteral(value);
  if (literal) return literal.value;
  if (value === null || typeof value !== "object") return null;
  if (seen.includes(value)) return "[Circular]";
  if (depth > 40) return null;
  return Array.isArray(value)
    ? jsonList(value, seen, depth, maxItems)
    : jsonFields(value as Record<string, unknown>, seen, depth, maxItems);
}

function jsonList(
  value: unknown[],
  seen: readonly object[],
  depth: number,
  maxItems: number,
): unknown[] {
  const next = [...seen, value];
  return value.slice(0, maxItems).map((item) => jsonPlain(item, next, depth + 1, maxItems));
}

function jsonFields(
  value: Record<string, unknown>,
  seen: readonly object[],
  depth: number,
  maxItems: number,
): Record<string, unknown> {
  const next = [...seen, value];
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).slice(0, 200))
    out[key] = jsonPlain(value[key], next, depth + 1, maxItems);
  return out;
}

/** Every value under `path`, in document order, at most `limit`. */
export function jsonMatch(root: unknown, path: readonly string[], limit: number): unknown[] {
  let current = [root];
  for (const segment of path) {
    const next: unknown[] = [];
    for (const value of current) next.push(...jsonChildren(value, segment, limit));
    current = next.slice(0, limit);
    if (current.length === 0) break;
  }
  return current;
}

function jsonChildren(value: unknown, segment: string, limit: number): unknown[] {
  if (segment === "*") {
    if (Array.isArray(value)) return value.slice(0, limit);
    if (value && typeof value === "object") return Object.values(value).slice(0, limit);
    return [];
  }
  if (Array.isArray(value)) {
    const index = Number(segment);
    return Number.isInteger(index) && index >= 0 && index < value.length ? [value[index]] : [];
  }
  if (value && typeof value === "object" && Object.hasOwn(value, segment))
    return [(value as Record<string, unknown>)[segment]];
  return [];
}

/** A match projected to the named fields; a missing field is null. */
export function jsonRecord(
  value: unknown,
  fields: Readonly<Record<string, JsonPath>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(fields)) {
    const found = jsonMatch(value, jsonSegments(fields[name] as JsonPath), 1);
    out[name] = found.length ? jsonPlain(found[0], [value as object], 0) : null;
  }
  return out;
}

/**
 * Slices `input` (a value, or JSON text) to the named paths. Throws on unusable paths, a bad
 * limit, or text that is not JSON; never on the data's shape.
 */
export function selectJson(
  input: unknown,
  select: JsonSelect,
  options: SelectJsonOptions = {},
): SelectJsonResult {
  const maxBytes = Math.max(64, options.maxBytes ?? 200_000);
  const encoder = new TextEncoder();
  const bytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;
  const decoded =
    typeof input === "string" && options.decode === "uri" ? decodeURIComponent(input) : input;
  const data: unknown = typeof decoded === "string" ? JSON.parse(decoded) : decoded;
  const values: Record<string, unknown[]> = {};
  const missing: string[] = [];
  const state = { truncated: false, budget: maxBytes };
  for (const name of Object.keys(select)) {
    const spec = normalise(select[name] as JsonPath | JsonSelection);
    const limit = Math.max(1, Math.min(500, Math.trunc(spec.limit ?? 500)));
    const matches = jsonMatch(data, jsonSegments(spec.path), limit + 1);
    if (matches.length > limit) state.truncated = true;
    if (matches.length === 0) missing.push(name);
    values[name] = take(matches.slice(0, limit), spec, bytes, state);
  }
  return finish(values, maxBytes, bytes, state.truncated, missing);
}

function take(
  matches: unknown[],
  spec: JsonSelection,
  bytes: (value: unknown) => number,
  state: { truncated: boolean; budget: number },
): unknown[] {
  const out: unknown[] = [];
  for (const value of matches) {
    const item = spec.fields ? jsonRecord(value, spec.fields) : jsonPlain(value, [], 0);
    const size = bytes(item) + 2;
    if (size > state.budget) {
      state.truncated = true;
      break;
    }
    state.budget -= size;
    out.push(item);
  }
  return out;
}

function normalise(raw: JsonPath | JsonSelection): JsonSelection {
  return typeof raw === "string" || Array.isArray(raw) ? { path: raw } : (raw as JsonSelection);
}

/** Keys, braces and commas also count; squeeze the tail until the whole answer fits. */
function finish(
  values: Record<string, unknown[]>,
  maxBytes: number,
  bytes: (value: unknown) => number,
  truncated: boolean,
  missing: string[],
): SelectJsonResult {
  let answer = JSON.stringify(values);
  while (bytes(answer) > maxBytes) {
    const last = Object.keys(values)
      .reverse()
      .find((name) => (values[name] as unknown[]).length > 0);
    if (!last) break;
    (values[last] as unknown[]).pop();
    truncated = true;
    answer = JSON.stringify(values);
  }
  return { values, bytes: bytes(answer), truncated, missing };
}

/** Source that defines `selectJson` and its helpers in page code, self-contained. */
export function selectJsonSource(): string {
  return [
    jsonSegments,
    jsonLiteral,
    jsonPlain,
    jsonList,
    jsonFields,
    jsonMatch,
    jsonChildren,
    jsonRecord,
    normalise,
    take,
    finish,
    selectJson,
  ]
    .map((fn) => fn.toString())
    .join("\n");
}
