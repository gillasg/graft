// graft read: flag bounds, the one browser.read cell, Markdown to stdout with a receipt, --json,
// an empty read named honestly, and exit codes. The browser is a stub, so nothing opens Chrome.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { parseArgs } from "browserkit/dist/args.js";
import {
  DAEMON_UNAVAILABLE,
  emptyMessage,
  formatReceipt,
  parseReadArgs,
  readCell,
  runRead,
} from "../dist/read-cmd.js";
import { staticRead } from "../dist/read-static.js";

const URL_ = "https://news.example/story";

function result(overrides = {}) {
  return {
    mode: "rendered",
    url: URL_,
    finalUrl: URL_,
    title: "A story",
    markdown: "# A story\n\nThe body.",
    text: "# A story\n\nThe body.",
    words: 4,
    chars: 22,
    truncated: false,
    ms: 1200,
    notes: [],
    ...overrides,
  };
}

function harness(value = result()) {
  const calls = [];
  const io = { stdout: "", stderr: "" };
  let clock = 0;
  const deps = {
    run: async (code, options) => {
      calls.push({ code, options });
      clock += 900;
      if (value instanceof Error) throw value;
      return value;
    },
    stdout: (text) => (io.stdout += text),
    stderr: (text) => (io.stderr += text),
    now: () => clock,
  };
  return { calls, io, deps };
}

test("defaults: rendered, 40k chars, 30 s, no selector, not quiet", () => {
  const options = parseReadArgs(parseArgs([URL_]));
  assert.equal(options.url, URL_);
  assert.equal(options.static, false);
  assert.equal(options.json, false);
  assert.equal(options.max, 40_000);
  assert.equal(options.timeoutMs, 30_000);
  assert.equal(options.selector, undefined);
  assert.equal(options.quiet, false);
});

test("--static, --selector, --max, --json, --browser and -q are read", () => {
  const options = parseReadArgs(
    parseArgs([
      "--static",
      "--selector",
      "main article",
      "--max",
      "8000",
      "--json",
      "--browser",
      "Work",
      "--timeout",
      "5000",
      "--quiet",
      URL_,
    ]),
  );
  assert.equal(options.static, true);
  assert.equal(options.selector, "main article");
  assert.equal(options.max, 8000);
  assert.equal(options.json, true);
  assert.equal(options.browser, "Work");
  assert.equal(options.timeoutMs, 5000);
  assert.equal(options.quiet, true);
});

test("--max is bounded and a bad number is refused", () => {
  assert.throws(() => parseReadArgs(parseArgs(["--max", "10", URL_])), /1000-200000/);
  assert.throws(() => parseReadArgs(parseArgs(["--max", "999999", URL_])), /1000-200000/);
  assert.throws(() => parseReadArgs(parseArgs(["--timeout", "soon", URL_])), /positive number/);
});

test("the cell asks browser.read for a hidden tab with the bounded options", () => {
  const code = readCell(parseReadArgs(parseArgs(["--max", "5000", URL_])));
  assert.equal(
    code,
    `return await browser.read(${JSON.stringify(URL_)}, ${JSON.stringify({ max: 5000, timeMs: 30_000 })});`,
  );
  const staticCode = readCell(parseReadArgs(parseArgs(["--static", "--selector", "main", URL_])));
  assert.match(staticCode, /"static":true/);
  assert.match(staticCode, /"selector":"main"/);
});

test("Markdown goes to stdout, the receipt to stderr, and the hidden-tab session is used", async () => {
  const { calls, io, deps } = harness();
  const code = await runRead(parseArgs([URL_]), deps);
  assert.equal(code, 0);
  assert.equal(io.stdout, "# A story\n\nThe body.\n");
  assert.equal(io.stderr, "rendered · 0.9 s · 22 chars\n");
  assert.equal(calls[0].options.session, "cli-read");
  assert.equal(calls[0].options.timeoutMs, 35_000);
  assert.match(calls[0].code, /browser\.read/);
});

test("--json prints the whole result, and -q drops the receipt", async () => {
  const truncated = result({ truncated: true, chars: 40_000 });
  const { io, deps } = harness(truncated);
  const code = await runRead(parseArgs(["--json", "--quiet", URL_]), deps);
  assert.equal(code, 0);
  assert.equal(io.stderr, "");
  assert.deepEqual(JSON.parse(io.stdout), truncated);
  assert.match(formatReceipt(truncated, 900), /truncated/);
});

test("an empty read is named as a wall or a JS-only page, exit 1", async () => {
  const { io, deps } = harness(result({ markdown: "  ", text: "" }));
  const code = await runRead(parseArgs([URL_]), deps);
  assert.equal(code, 1);
  assert.equal(io.stdout, "");
  assert.match(io.stderr, /READ_EMPTY/);
  assert.match(io.stderr, /graft fetch/);
  assert.match(
    emptyMessage(result({ mode: "static", markdown: "" })),
    /without a tab|JavaScript-only/,
  );
});

test("a failed cell exits 1 with its own message; a bad URL exits 2", async () => {
  const failed = harness(new Error("TARGET_LOST: the page closed"));
  assert.equal(await runRead(parseArgs([URL_]), failed.deps), 1);
  assert.match(failed.io.stderr, /TARGET_LOST/);

  const bad = harness();
  assert.equal(await runRead(parseArgs(["file:///etc/passwd"]), bad.deps), 2);
  assert.match(bad.io.stderr, /graft read only supports http and https/);

  const usage = harness();
  assert.equal(await runRead(parseArgs(["--help"]), usage.deps), 0);
  assert.match(usage.io.stdout, /Usage: graft read/);
});

test("--static with no daemon running falls back to the standalone reader", async () => {
  const down = harness(
    new Error("Graft is not running. Open Chrome with Graft loaded, then retry."),
  );
  let fallbackUrl;
  down.deps.staticRead = async (url) => {
    fallbackUrl = url;
    return result({
      mode: "static",
      markdown: "# Standalone\n\nFetched plainly.",
      text: "# Standalone\n\nFetched plainly.",
    });
  };
  assert.equal(await runRead(parseArgs(["--static", URL_]), down.deps), 0);
  assert.equal(fallbackUrl, URL_);
  assert.match(down.io.stdout, /Fetched plainly/);
  assert.match(down.io.stderr, /^static ·/);
  assert.match(DAEMON_UNAVAILABLE.source, /not running/);
});

test("a --static page failure and a rendered daemon failure do not fall back", async () => {
  const pageFailure = harness(new Error("TARGET_LOST: the page closed"));
  let called = false;
  pageFailure.deps.staticRead = async () => {
    called = true;
    return result();
  };
  assert.equal(await runRead(parseArgs(["--static", URL_]), pageFailure.deps), 1);
  assert.equal(called, false);
  assert.match(pageFailure.io.stderr, /TARGET_LOST/);

  const rendered = harness(new Error("Graft is not running."));
  rendered.deps.staticRead = async () => {
    called = true;
    return result();
  };
  assert.equal(await runRead(parseArgs([URL_]), rendered.deps), 1);
  assert.equal(called, false, "only --static reads go standalone");
});

test("staticRead turns one HTTP response into Markdown with no daemon", async () => {
  const body = [
    ...Array.from(
      { length: 6 },
      (_, i) => `<p>Paragraph ${i} of the story carries enough plain words to read well.</p>`,
    ),
  ].join("");
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      `<!doctype html><html><head><title>Plain Story</title></head><body><article><h1>Plain Story</h1>${body}</article></body></html>`,
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = `http://127.0.0.1:${server.address().port}/story`;
    const read = await staticRead(url, { max: 40_000, timeoutMs: 10_000 });
    assert.equal(read.mode, "static");
    assert.equal(read.finalUrl, url);
    assert.match(read.markdown, /Paragraph 0 of the story/);
    assert.match(read.markdown, /Paragraph 5 of the story/);
    assert.ok(
      read.notes.some((note) => /no daemon/.test(note)),
      JSON.stringify(read.notes),
    );
  } finally {
    server.close();
  }
});
