// Locator reads (count, boundingBox, isVisible, waitFor, ...) and the frame text page.read takes
// are Graft's own page code too. While a vault-filled password sits in a field they must still run,
// or the agent cannot find a captcha box or check a form it is filling. A read is trusted only when
// it is exactly the code __locatorRead builds, with one of these fixed functions (none can return a
// field's value) and JSON for every other part, so agent code cannot slip in a character.
import { browserPlaywrightApi } from "./code-api-playwright.js";

/** The frame text page.read collects from each iframe: innerText never holds a field's value. */
export const FRAME_TEXT_READ =
  'JSON.stringify({title: document.title, text: (document.body && document.body.innerText) || ""})';

/** One top-level `function name(...) {...}` from a prelude chunk, exactly as the sandbox sees it. */
export function preludeFunction(source: string, name: string): string | undefined {
  const start = source.indexOf(`\nfunction ${name}(`);
  if (start < 0) return undefined;
  const end = source.indexOf("\n}\n", start + 1);
  return end < 0 ? undefined : source.slice(start + 1, end + 2);
}

export interface TrustedLocatorReads {
  resolver: string;
  ops: string[];
}

// Reads that return a count, a box, a flag, visible text or an attribute; inputValue and
// evaluate(fn) are left out on purpose.
const SAFE_OPS = [
  "all",
  "count",
  "innerText",
  "textContent",
  "isVisible",
  "isChecked",
  "allInnerTexts",
  "allTextContents",
  "getAttribute",
  "boundingBox",
  "scrollIntoViewIfNeeded",
];

function opOf(source: string, name: string): string | undefined {
  const start = source.indexOf(`\n    ${name}: `);
  if (start < 0) return undefined;
  const line = source.slice(start + 1, source.indexOf("\n", start + 1));
  const from = line.indexOf("read(");
  if (from < 0) return undefined;
  let body = line.slice(from + 5);
  if (name === "all") return body.slice(0, body.indexOf(")}, (_, i) => at(i)"));
  body = body.replace(/,$/, "").replace(/\)$/, "");
  return name === "getAttribute" ? body.replace(/, name$/, "") : body;
  return body;
}

function waitForOp(source: string): string | undefined {
  const head = "return __waitUntil(() => read(";
  const start = source.indexOf(head);
  const end = source.indexOf("}, state), options", start);
  return start < 0 || end < 0 ? undefined : source.slice(start + head.length, end + 1);
}

/** The same renaming __anonymous (code-api-page.ts) applies to every expression it sends. */
function anonymous(text: string): string {
  return text.replace(/(^|[(,]\s*)function\s+[\w$]+\s*\(/g, "$1function (");
}

/** The locator read pieces, spelled as this build of the code runtime sends them. */
export function trustedLocatorSources(source = browserPlaywrightApi): TrustedLocatorReads {
  const resolver = (preludeFunction(source, "__resolveInPage") ?? "")
    .split("__resolveInPage")
    .join("q");
  // The pick first()/nth() actions make: it returns a point and stamps the element, never a value.
  const pick = preludeFunction(source, "__pickInPage");
  const ops = [...SAFE_OPS.map((name) => opOf(source, name)), waitForOp(source), pick].filter(
    (op): op is string => Boolean(op),
  );
  const declared = anonymous(`var q = ${resolver}`).slice("var q = ".length);
  return { resolver: declared, ops: ops.map(anonymous) };
}

const INDEX =
  " var index = -?\\d+; found = index < 0 \\? found\\.slice\\(index\\)\\.slice\\(0, 1\\) : found\\.slice\\(index, index \\+ 1\\);";

function json(text: string | undefined): boolean {
  if (text === undefined) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Whether an expression is exactly a built-in locator read with JSON data. */
export function isTrustedLocatorExpression(
  expression: string,
  reads: TrustedLocatorReads,
): boolean {
  if (!reads.resolver) return false;
  const head = `(() => { var q = ${reads.resolver}; var found = q(`;
  if (!expression.startsWith(head) || !expression.endsWith("); })()")) return false;
  const rest = expression.slice(head.length, -"); })()".length);
  for (const op of reads.ops) {
    const tail = ` return (${op})(found, `;
    const at = rest.lastIndexOf(tail);
    if (at < 0) continue;
    const arg = rest.slice(at + tail.length);
    const front = rest.slice(0, at).replace(new RegExp(`${INDEX}$`), "");
    if (!front.endsWith(");")) continue;
    if (json(front.slice(0, -2)) && (arg === "undefined" || json(arg))) return true;
  }
  return false;
}
