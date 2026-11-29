// Graft's own page reads (page.read, page.challenges, bu.state's probes) are page code too, so the
// vault-fill lock used to refuse them and left the agent unable to read its own sign-up form. A
// read is let through only when its expression is exactly one of these built-in functions called
// with plain JSON data: agent code cannot change a character of it, so it cannot read a field.
import type { BrowserStep } from "@browserkit/protocol";
import * as readers from "./page-readers.js";
import { browserMediaChallengesApi } from "./code-api-media-challenges.js";
import { browserFastApi } from "./code-api-page.js";
import { browserListApi } from "./code-api-list.js";
import { browserScrollersApi } from "./code-api-scrollers.js";

/** One top-level `function name(...) {...}` from a prelude chunk, exactly as the sandbox sees it. */
export function preludeFunction(source: string, name: string): string | undefined {
  const start = source.indexOf(`\nfunction ${name}(`);
  if (start < 0) return undefined;
  const end = source.indexOf("\n}\n", start + 1);
  return end < 0 ? undefined : source.slice(start + 1, end + 2);
}

/** The same compaction page.read applies before sending its batch (code-api-read.ts). */
function compact(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"))
    .join("\n");
}

// The code runtime runs Graft's compiled files, while an extension bundle prints the same
// functions differently, so the extension build bakes in the runtime's spelling.
declare const __GRAFT_TRUSTED_READS__: TrustedReads | undefined;

interface TrustedReads {
  calls: string[];
  tokens: string[];
}

/** The built-in reads, spelled as this build of the code runtime sends them. */
export function trustedReadSources(): TrustedReads {
  const own = (fn: { toString(): string }) => fn.toString();
  const pieces = [
    readers.__readMetadata,
    readers.__readPageData,
    readers.__readMarkdown,
    readers.__expandRead,
    readers.__waitRead,
    readers.__readProbe,
    readers.__readWindowScroll,
    readers.__readBatch,
  ].map(own);
  const prelude = [
    preludeFunction(browserMediaChallengesApi, "__pageChallenge"),
    preludeFunction(browserFastApi, "__pageSelection"),
    preludeFunction(browserListApi, "__listStep"),
    preludeFunction(browserScrollersApi, "__scrollerStep"),
  ].filter((text): text is string => Boolean(text));
  const all = [...pieces, ...prelude];
  const fns =
    "{expand: " +
    compact(own(readers.__expandRead)) +
    ", wait: " +
    compact(own(readers.__waitRead)) +
    ", markdown: " +
    compact(own(readers.__readMarkdown)) +
    ", data: " +
    compact(own(readers.__readPageData)) +
    ", metadata: " +
    compact(own(readers.__readMetadata)) +
    ", probe: " +
    compact(own(readers.__readProbe)) +
    "}";
  return { calls: [...all, ...all.map(compact)], tokens: [fns, ...all] };
}

let cached: TrustedReads | undefined;

/** Whether an expression is a built-in read: `(fn)(args)`, args only JSON or built-in functions. */
export function isTrustedReadExpression(expression: string): boolean {
  cached ??=
    typeof __GRAFT_TRUSTED_READS__ === "undefined" ? trustedReadSources() : __GRAFT_TRUSTED_READS__;
  for (const fn of cached.calls) {
    const head = `(${fn})(`;
    if (!expression.startsWith(head) || !expression.endsWith(")")) continue;
    let args = expression.slice(head.length, -1);
    // Longest first, so a function never matches inside the object of functions.
    for (const token of cached.tokens) args = args.split(token).join("null");
    try {
      JSON.parse(`[${args}]`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** A step that runs only a built-in read, never code the agent wrote. */
export function isTrustedRead(step: BrowserStep): boolean {
  return step.op === "evaluate" && isTrustedReadExpression(step.expression);
}
