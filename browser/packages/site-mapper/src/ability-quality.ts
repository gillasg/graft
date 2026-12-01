// Checks an ability must pass before it is stored, with no model involved:
// - its output: requested fields filled, no code or markup leftovers, rows that vary, no field
//   holding a whole card's badge text, no cut-off text;
// - its safety label: a flow that signs out, signs in or changes the account is never a `read`;
// - its source: a live session, bearer or CSRF token is read at run time, never stored verbatim.

import type { Ability } from "./abilities.js";
import { rowsOf } from "./ability-records.js";

export type OutputFinding =
  | "empty_field"
  | "zero_field"
  | "leftover"
  | "duplicate_rows"
  | "constant_field"
  | "card_text"
  | "truncated";

export interface OutputIssue {
  check: OutputFinding;
  field?: string;
  detail: string;
}

const LEFTOVER =
  /\bundefined\b|\[object Object\]|<\/?(?:div|span|script|style)\b|\bfunction\s*\(|\{\{[^}]*\}\}|^\s*[.#][\w-]+\s*\{/i;
// Short status labels a card carries next to the real value (badges, ribbons, promos).
const BADGE =
  /\b\d{1,3}% on time\b|\b(?:guest favou?rite|best seller|sponsored|recommended|top rated|new|sold out|limited offer|free cancellation)\b/i;

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && !value.trim());
}

function recordsOf(results: readonly unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const result of results) {
    const rows = rowsOf(result) ?? [result];
    for (const row of rows)
      if (row && typeof row === "object" && !Array.isArray(row))
        out.push(row as Record<string, unknown>);
  }
  return out;
}

/** The fields an ability promises: its required outputs, else its output properties. */
export function requestedFields(ability: Pick<Ability, "outputs">): string[] {
  const outputs = (ability.outputs ?? {}) as {
    required?: unknown;
    properties?: unknown;
    items?: { required?: unknown; properties?: unknown };
  };
  const source = outputs.items ?? outputs;
  if (Array.isArray(source.required))
    return source.required.filter((key): key is string => typeof key === "string");
  if (source.properties && typeof source.properties === "object")
    return Object.keys(source.properties);
  return [];
}

/**
 * Lints the results of an ability's test runs. Empty means the output looks right. `fields` are the
 * requested fields; without them every field any row carries is checked for emptiness.
 */
export function lintOutput(
  results: readonly unknown[],
  fields: readonly string[] = [],
): OutputIssue[] {
  const rows = recordsOf(results);
  if (!rows.length) return [];
  const keys = fields.length ? [...fields] : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const issues: OutputIssue[] = [];
  for (const key of keys) issues.push(...fieldIssues(key, rows));
  if (rows.length > 1 && new Set(rows.map((row) => JSON.stringify(row))).size === 1)
    issues.push({ check: "duplicate_rows", detail: `all ${rows.length} rows are identical` });
  return issues;
}

function fieldIssues(key: string, rows: Record<string, unknown>[]): OutputIssue[] {
  const values = rows.map((row) => row[key]);
  if (values.every(isBlank))
    return [{ check: "empty_field", field: key, detail: `${key} is empty in every row` }];
  const issues: OutputIssue[] = zeroIssues(key, values);
  const texts = values.filter((value): value is string => typeof value === "string");
  const leftover = texts.find((text) => LEFTOVER.test(text));
  if (leftover)
    issues.push({
      check: "leftover",
      field: key,
      detail: `${key} holds "${leftover.slice(0, 40)}"`,
    });
  const badge = texts.find((text) => BADGE.test(text) && text.length <= 40);
  if (badge && texts.every((text) => BADGE.test(text) || isBlank(text)))
    issues.push({ check: "card_text", field: key, detail: `${key} holds badge text "${badge}"` });
  if (texts.some((text) => /(?:…|\.\.\.)\s*$/.test(text)))
    issues.push({ check: "truncated", field: key, detail: `${key} is cut off with "…"` });
  if (
    rows.length >= 3 &&
    texts.length === rows.length &&
    new Set(texts).size === 1 &&
    !isBlank(texts[0])
  )
    issues.push({
      check: "constant_field",
      field: key,
      detail: `${key} is "${texts[0]}" in every row`,
    });
  return issues;
}

/** Share of rows a number may be 0 in before the field reads as unmapped (DEV.to reading time 0
 * on 4 of 5 rows passed every test: a parse that fell back to 0 looks like a value). */
const ZERO_SHARE = 0.75;

function zeroIssues(key: string, values: readonly unknown[]): OutputIssue[] {
  const numbers = values.filter(
    (value) =>
      typeof value === "number" ||
      (typeof value === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)),
  );
  if (values.length < 3 || numbers.length !== values.length) return [];
  const zeros = numbers.filter((value) => Number(value) === 0).length;
  if (zeros / values.length < ZERO_SHARE) return [];
  return [
    {
      check: "zero_field",
      field: key,
      detail: `${key} is 0 in ${zeros} of ${values.length} rows (likely not read from the page)`,
    },
  ];
}

/** Throws when the output lint finds a problem; the message says what to fix. */
export function assertOutput(
  name: string,
  results: readonly unknown[],
  fields: readonly string[],
): void {
  const issues = lintOutput(results, fields);
  if (!issues.length) return;
  throw new Error(
    `ABILITY_OUTPUT_INVALID: ${name}: ${issues.map((issue) => issue.detail).join("; ")}. ` +
      "Fix the selectors or field mapping so each requested field has its real value",
  );
}

// Steps that sign out, sign in or change the account. A flow with one of these is never a read.
const AUTH_ACTION =
  /\b(?:log ?out|sign ?out|log ?in|sign ?in|sign ?up|register|switch account|delete account|deactivate|change (?:password|email|username)|update[-_ ]?username|reset password|two[- ]factor|verify (?:email|phone))\b|\/(?:logout|signout|login|signin)\b/i;
// Graft's own sign-in helper keeps a read signed in; it is not part of the site's flow.
const OWN_SIGN_IN = /\bbu\.signIn\w*\s*\(/g;

/** Words describing what each way does: step targets, script source, request paths. */
function wayWords(ability: Ability): string[] {
  const words: string[] = [];
  for (const way of ability.ways) {
    if (way.kind === "script") words.push(way.code.replace(OWN_SIGN_IN, ""));
    else if (way.kind === "steps" && Array.isArray(way.steps))
      for (const step of way.steps) words.push(stepWords(step));
  }
  return words;
}

function stepWords(step: unknown): string {
  if (!step || typeof step !== "object") return "";
  const shape = step as {
    target?: { name?: unknown; text?: unknown };
    args?: unknown[];
    expectRequest?: { path?: unknown };
  };
  return [shape.target?.name, shape.target?.text, shape.expectRequest?.path, ...(shape.args ?? [])]
    .filter((item): item is string => typeof item === "string")
    .join(" ");
}

/** The first sign-out, sign-in or account-change action the ability performs. */
export function authAction(ability: Ability): string | undefined {
  for (const text of wayWords(ability)) {
    const match = AUTH_ACTION.exec(text);
    if (match) return match[0];
  }
  return undefined;
}

/** The sign-in, sign-out or account action a script performs, if any. */
export function scriptAuthAction(code: string): string | undefined {
  return AUTH_ACTION.exec(code.replace(OWN_SIGN_IN, ""))?.[0];
}

/** Refuses a `read` label on a flow that signs out, signs in or changes the account. */
export function assertReadIsSafe(ability: Ability): void {
  if (ability.kind !== "read") return;
  const action = authAction(ability);
  if (action)
    throw new Error(
      `ABILITY_AUTH_FLOW: ${ability.name} performs "${action}", so it is not a read. ` +
        "Sign-in and sign-out flows are not saved as abilities; save account changes as a write",
    );
}

// A captured token written into a way: CSRF, session or auth values assigned to a literal.
const TOKEN_LITERAL =
  /\b(?:x-?csrf-?token|csrf[_-]?token|xsrf[_-]?token|x-xsrf-token|session[_-]?(?:id|token)|sessionid|auth[_-]?token|id[_-]?token|refresh[_-]?token|access[_-]?token|bearer)\b["']?\s*[:=,]\s*["'](?<value>[A-Za-z0-9._~+/=%-]{16,})["']/i;

/** Every live token the run saw (cookies, auth headers), passed in by the caller. */
export function embeddedToken(ability: Ability, live: readonly string[] = []): string | undefined {
  const source = JSON.stringify(ability.ways).replace(/\\"/g, '"');
  const literal = TOKEN_LITERAL.exec(source);
  if (literal) return literal[0].split(/[:=,]/)[0]?.replace(/["']/g, "").trim();
  return live.find((token) => token.length >= 16 && source.includes(token))
    ? "a live session token"
    : undefined;
}

export function assertNoToken(ability: Ability, live: readonly string[] = []): void {
  const found = embeddedToken(ability, live);
  if (found)
    throw new Error(
      `ABILITY_HARDCODED_TOKEN: ${ability.name} stores ${found} verbatim. ` +
        "Read it from the page or cookie at run time instead",
    );
}
