import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { checkFetchUrl } from "./fetch-cmd.js";
import type { DaemonHost } from "./host.js";
import { staticRead as standaloneStaticRead, type StaticReadOptions } from "./read-static.js";

// `graft read <url>`: one page as readable Markdown, in the user's signed-in Chrome. The default
// opens a background tab nobody sees (a JS-rendered page or one behind the user's login reads
// normally), waits for it to settle, reads it with page.read() and closes it. --static reads one
// fetched HTML response with no tab at all. No model is called.

export const READ_HELP = `Usage: graft read [options] <url>

Reads one page as clean Markdown with the user's signed-in Chrome:
  graft read https://example.com/article
  graft read --static --max 20000 https://news.example/story | head -60

      --static            fetch the HTML and read that, with no tab (fastest; no JavaScript).
                          With no Graft daemon running it falls back to a standalone HTTP
                          fetch (no Chrome cookies), instead of failing.
      --selector <css>    read only this part of the page
      --max <chars>       cap the text (40000; 1000-200000)
      --json              print {mode, url, finalUrl, title, markdown, words, chars, truncated, ...}
      --timeout <ms>      how long the page may take to settle (30000)
      --browser <name>    which connected Chrome profile to use (see graft browsers)
      --quiet             no receipt on stderr

The default mode opens a background tab and closes it when done, so nothing comes to the front.
A login wall or a bot check is reported as such, never bypassed.`;

export interface ReadOptions {
  url: string;
  json: boolean;
  static: boolean;
  selector?: string;
  max: number;
  timeoutMs: number;
  browser?: string;
  quiet: boolean;
  help: boolean;
}

export interface ReadResult {
  mode: string;
  url: string;
  finalUrl: string;
  title: string;
  byline?: string;
  published?: string;
  siteName?: string;
  markdown: string;
  text: string;
  words: number;
  chars: number;
  truncated: boolean;
  ms: number;
  notes?: string[];
}

export interface ReadDeps {
  run(
    code: string,
    options: { session: string; timeoutMs: number; browser?: string },
  ): Promise<unknown>;
  stdout(text: string): void;
  stderr(text: string): void;
  now?: () => number;
  /** The daemon-free `--static` reader (tests stub it; the command wires the real one). */
  staticRead?(url: string, options: StaticReadOptions): Promise<ReadResult>;
}

/** A failure that means no daemon answered, so a `--static` read can go standalone. */
export const DAEMON_UNAVAILABLE =
  /Graft is not running|did not answer the connection|ECONNREFUSED/i;

const MAX_DEFAULT = 40_000;
const MAX_FLOOR = 1_000;
const MAX_CEILING = 200_000;
const TIMEOUT_DEFAULT = 30_000;

function positive(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive number`);
  return parsed;
}

/** Parses and bounds the flags; a bad --max or --timeout is refused before Chrome. */
export function parseReadArgs(args: Args): ReadOptions {
  const url = args.positional[0] ?? "";
  const help = has(args, "help");
  if (!help && !url) throw new Error(READ_HELP);
  const max = positive(flag(args, "max"), "--max", MAX_DEFAULT);
  if (max < MAX_FLOOR || max > MAX_CEILING)
    throw new Error(`--max is ${MAX_FLOOR}-${MAX_CEILING} characters`);
  const selector = flag(args, "selector");
  const browser = flag(args, "browser");
  return {
    url,
    json: has(args, "json"),
    static: has(args, "static"),
    ...(selector ? { selector } : {}),
    max,
    timeoutMs: positive(flag(args, "timeout"), "--timeout", TIMEOUT_DEFAULT),
    ...(browser ? { browser } : {}),
    quiet: has(args, "quiet"),
    help,
  };
}

/** The one browser cell: browser.read opens the hidden tab (or the static fetch) and closes it. */
export function readCell(options: ReadOptions): string {
  const readOptions = {
    max: options.max,
    timeMs: options.timeoutMs,
    ...(options.static ? { static: true } : {}),
    ...(options.selector ? { selector: options.selector } : {}),
  };
  return `return await browser.read(${JSON.stringify(options.url)}, ${JSON.stringify(readOptions)});`;
}

/** A page with no readable text is not an empty page: say what it likely is. */
export function emptyMessage(result: ReadResult): string {
  const where = result.finalUrl || result.url;
  if (result.mode === "static")
    return `READ_EMPTY: ${where} had no readable text in its HTML (a JavaScript-only page?). Read it with a tab: graft read ${result.url}`;
  return `READ_EMPTY: ${where} had no readable text (an empty page, a login wall or an image). Try graft fetch ${result.url} to see the raw response.`;
}

export function formatReceipt(result: ReadResult, elapsedMs: number): string {
  const seconds = (Math.max(0, elapsedMs) / 1000).toFixed(1);
  const truncated = result.truncated ? " · truncated (raise --max to read more)" : "";
  return `${result.mode} · ${seconds} s · ${result.chars} chars${truncated}\n`;
}

function isResult(value: unknown): value is ReadResult {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as ReadResult).markdown === "string" &&
    typeof (value as ReadResult).mode === "string"
  );
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The standalone `--static` read, naming both failures when it also fails. */
async function staticFallback(
  deps: ReadDeps,
  options: ReadOptions,
  cause: unknown,
): Promise<ReadResult> {
  try {
    return await (deps.staticRead ?? standaloneStaticRead)(options.url, {
      ...(options.selector ? { selector: options.selector } : {}),
      max: options.max,
      timeoutMs: options.timeoutMs,
    });
  } catch (fallbackError) {
    throw new Error(
      `${message(cause)} (and the standalone read failed: ${message(fallbackError)})`,
      { cause: fallbackError },
    );
  }
}

/**
 * The read itself: one browser cell, except that a `--static` read with no daemon answering
 * falls back to a standalone HTTP fetch -> Markdown (--static needs no tab and no JavaScript,
 * so no daemon is no reason to fail it). Any other failure, and every rendered read, surfaces
 * as itself.
 */
async function readOne(deps: ReadDeps, options: ReadOptions): Promise<ReadResult> {
  try {
    const value = await deps.run(readCell(options), {
      session: "cli-read",
      timeoutMs: options.timeoutMs + 5_000,
      ...(options.browser ? { browser: options.browser } : {}),
    });
    if (!isResult(value)) throw new Error("the page read returned no result");
    return value;
  } catch (error) {
    if (options.static && DAEMON_UNAVAILABLE.test(message(error)))
      return staticFallback(deps, options, error);
    throw error;
  }
}

/** Runs the command; 2 for bad usage, 1 for a failed or empty read, 0 when text came back. */
export async function runRead(args: Args, deps: ReadDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  let options: ReadOptions;
  try {
    options = parseReadArgs(args);
    if (!options.help) checkFetchUrl(options.url, "graft read");
  } catch (error) {
    deps.stderr(`${message(error)}\n`);
    return 2;
  }
  if (options.help) {
    deps.stdout(`${READ_HELP}\n`);
    return 0;
  }
  const started = now();
  let result: ReadResult;
  try {
    result = await readOne(deps, options);
  } catch (error) {
    deps.stderr(`graft read: ${message(error)}\n`);
    return 1;
  }
  if (!result.markdown.trim() && !result.text.trim()) {
    deps.stderr(`graft read: ${emptyMessage(result)}\n`);
    return 1;
  }
  if (options.json) deps.stdout(`${JSON.stringify(result, null, 2)}\n`);
  else deps.stdout(result.markdown.trimEnd() + "\n");
  if (!options.quiet) deps.stderr(formatReceipt(result, now() - started));
  return 0;
}

export function readCommand(host: DaemonHost): Command {
  return {
    name: "read",
    group: "Browser",
    summary: "read a page as clean Markdown in a hidden background tab",
    help: READ_HELP,
    run: (args) =>
      runRead(args, {
        run: (code, options) => host.runInBrowser(code, options),
        stdout: (text) => process.stdout.write(text),
        stderr: (text) => process.stderr.write(text),
      }),
  };
}
