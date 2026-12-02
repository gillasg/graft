import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launchChrome, parseTrailingJson, spawnWithLogFile } from "./cli-exec.mjs";
import { diffDaemonAudit, parseDaemonBlocks } from "./daemon-audit.mjs";
import {
  buildFilmstrip,
  buildFilmstripHtml,
  collectFilmstripFrames,
  orderFilmstripFrames,
  planGrid,
} from "./filmstrip.mjs";
import {
  collectLiteralSecrets,
  extractSecretStrings,
  redactText,
  scanDirectory,
  scanTextForLeaks,
  secretsFromAuthJson,
} from "./leak-guard.mjs";
import {
  createHttpMcpClient,
  createStdioMcpClient,
  parseJsonRpcLines,
  parseMcpHttpResponse,
} from "./mcp-client.mjs";
import {
  extractCritique,
  jsonObjectAt,
  parseOpencodeJsonl,
  qaAuthMissing,
} from "./opencode-run.mjs";
import { buildQaArgs, buildQaBrief, buildQaFallbackBrief, QA_RESULT_MARKER } from "./qa-brief.mjs";
import { detectSiteBlock, findRealSite, REAL_SITES, siteHost } from "./real-sites.mjs";
import { attentionMatches, runFinished, skipReasonOf } from "./phase-features.mjs";
import { cellReport, READ_WEB_ARGS } from "./phase-browser.mjs";
import { poolEntry } from "./phase-real-sites.mjs";
import { tabDelta } from "./graft-tabs.mjs";
import { DEFAULT_QA_MODEL, parseSoakArgs, runMacSoak } from "./run.mjs";
import {
  INR_PER_USD,
  aggregateSpend,
  calculateCostUsd,
  formatSpendMarkdown,
  normalizeGeminiUsage,
} from "./spend.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const OPENCODE_AUTH = JSON.stringify([
  {
    id: "cred_0123456789abcdef",
    integrationID: "opencode-go",
    label: "OpenCode Go",
    active: true,
    value: { type: "key", key: "oc_sk_nested_secret_value_abcdef123456" },
  },
  { id: "cred_second", value: { nested: { token: "deeply-nested-token-value-xyz" } } },
]);

test("leak-guard extracts nested OpenCode secrets and catches both secret sources", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mac-soak-leak-"));
  try {
    const geminiKey = "gemini-literal-secret-value-987654";
    const nested = [...extractSecretStrings(JSON.parse(OPENCODE_AUTH))];
    assert.ok(nested.includes("oc_sk_nested_secret_value_abcdef123456"));
    assert.ok(nested.includes("deeply-nested-token-value-xyz"));
    const fromRaw = secretsFromAuthJson(OPENCODE_AUTH);
    assert.deepEqual(new Set(fromRaw), new Set(nested));
    assert.ok(
      secretsFromAuthJson('broken: "value-long-enough-to-keep"').includes(
        "value-long-enough-to-keep",
      ),
    );

    const literals = collectLiteralSecrets({
      GEMINI_API_KEY: geminiKey,
      OPENCODE_AUTH_JSON: OPENCODE_AUTH,
    });
    assert.ok(literals.includes(geminiKey));
    assert.ok(literals.includes("oc_sk_nested_secret_value_abcdef123456"));

    const googlePattern = "AIzaSyD-1234567890abcdefghij123456";
    const bearerPattern = "Bearer graft_mcp_abc123def456ghi789";
    await writeFile(join(dir, "clean.json"), '{"ok":true,"status":"pass"}\n', "utf8");
    await writeFile(
      join(dir, "dirty.log"),
      `gemini=${geminiKey}\nopencode=${nested[0]}\ngoogle=${googlePattern}\nauth=${bearerPattern}\n`,
      "utf8",
    );
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      Buffer.from(geminiKey, "utf8"),
    ]);
    await writeFile(join(dir, "shot.png"), pngBytes);

    const first = await scanDirectory(dir, { literalSecrets: literals, redact: true });
    assert.equal(first.ok, false);
    assert.equal(first.skippedBinary, 1);
    assert.equal(first.scannedFiles, 2);
    const patterns = first.findings.map((finding) => finding.pattern);
    assert.ok(patterns.includes("literal-secret"));
    assert.ok(patterns.includes("google-api-key"));
    assert.ok(patterns.includes("bearer-token"));

    const second = await scanDirectory(dir, { literalSecrets: literals, redact: false });
    assert.equal(second.ok, true);
    assert.equal(second.findings.length, 0);
    const redacted = await readFile(join(dir, "dirty.log"), "utf8");
    assert.equal(redacted.includes(geminiKey), false);
    assert.equal(redacted.includes(nested[0]), false);
    assert.equal(scanTextForLeaks(redactText(bearerPattern)).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon audit parses block lines and counts only blocks added during the soak", () => {
  const log = [
    "Graft daemon: event loop blocked 12 ms (heap 120 MB)",
    "noise",
    "Graft daemon: event loop blocked for 4100 ms so far, main thread is at:",
    "Graft daemon: event loop blocked 7 ms (heap 130 MB)",
  ].join("\n");
  const parsed = parseDaemonBlocks(log);
  assert.equal(parsed.count, 3);
  assert.equal(parsed.totalMs, 4119);
  assert.equal(parsed.maxMs, 4100);
  const diff = diffDaemonAudit({ count: 1 }, { count: 3, recentBlocks: [4100, 7] });
  assert.equal(diff.newBlocks, 2);
  assert.equal(diff.newMaxMs, 4100);
  assert.equal(diff.newTotalMs, 4107);
});

test("spend calculator computes exact USD and INR with cached tokens", () => {
  const usd = calculateCostUsd(
    { input: 1_000_000, cached: 1_000_000, output: 100_000 },
    "google/gemini-4-hydrogen",
  );
  assert.equal(usd, 2.325);

  const gemini = normalizeGeminiUsage(
    {
      promptTokenCount: 1500,
      cachedContentTokenCount: 500,
      candidatesTokenCount: 200,
      thoughtsTokenCount: 50,
    },
    "google/gemini-4-hydrogen",
  );
  assert.equal(gemini.input, 1000);
  assert.equal(gemini.cached, 500);
  assert.equal(gemini.output, 250);

  const summary = aggregateSpend({
    chatResults: [
      {
        model: "google/gemini-4-hydrogen",
        usage: { turns: 2, input: 1000, cacheRead: 500, output: 250 },
      },
    ],
    toolUsageEntries: [
      {
        provider: "google",
        model: "gemini-4-hydrogen",
        input: 500,
        cacheRead: 0,
        cacheWrite: 0,
        output: 100,
      },
    ],
    inrRate: INR_PER_USD,
  });
  assert.equal(summary.inrPerUsd, 96);
  assert.equal(summary.total.input, 1500);
  assert.equal(summary.total.cached, 500);
  assert.equal(summary.total.output, 350);
  assert.ok(summary.total.costInr > 0);
  const markdown = formatSpendMarkdown(summary);
  assert.ok(markdown.includes("₹96/$"));
  assert.equal(markdown.includes("QA Vision Audit"), false);
});

test("OpenCode QA builder, stream parser and critique extraction", () => {
  const jobs = parseOpencodeJsonl(
    [
      JSON.stringify({ type: "text", sessionID: "ses_1", part: { type: "text", text: "one" } }),
      JSON.stringify({ type: "text", sessionID: "ses_1", part: { type: "text", text: "two" } }),
      JSON.stringify({
        type: "step_finish",
        sessionID: "ses_1",
        part: {
          tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 3, write: 0 } },
          cost: 0,
        },
      }),
    ].join("\n"),
  );
  assert.equal(jobs.answer, "one\ntwo");
  assert.equal(jobs.sessionID, "ses_1");
  assert.equal(jobs.usage.input, 10);
  assert.equal(jobs.usage.cacheRead, 3);
  assert.equal(jobs.usage.output, 4);

  const answer = `thinking out loud {"not":"the result"}\n${QA_RESULT_MARKER} {"overallPass":true,"findings":[]}`;
  assert.deepEqual(extractCritique(answer), { overallPass: true, findings: [] });
  assert.deepEqual(jsonObjectAt('x {"a":{"b":"}"}} y', 0), { a: { b: "}" } });

  const args = buildQaArgs({
    model: DEFAULT_QA_MODEL,
    files: ["/tmp/a.png", "/tmp/b.png"],
    prompt: "BRIEF",
  });
  assert.deepEqual(args.slice(0, 2), ["--standalone", "run"]);
  assert.equal(args[args.indexOf("--model") + 1], DEFAULT_QA_MODEL);
  assert.ok(args.includes("--auto"));
  assert.ok(args.includes("--archived"));
  assert.equal(args.filter((arg) => arg === "-f").length, 2);
  assert.equal(args.at(-1), "BRIEF");
  assert.equal(qaAuthMissing({}), true);
  assert.equal(qaAuthMissing({ OPENCODE_AUTH_JSON: "[]" }), false);
});

test("the QA brief is time-boxed, secret-blind and always asks for its verdict", () => {
  const brief = buildQaBrief({
    site: "https://openlibrary.org",
    model: "google/gemini-4-hydrogen",
    thinking: "medium",
    phaseSummary: [{ name: "phase1", ok: true }],
    screenshots: ["/tmp/ui-open.png"],
    grid: "/tmp/screenshots/mac-soak-grid.png",
    outDir: "/tmp/soak-artifacts",
  });
  // The pilot is time-boxed and focused: a wide tour is what timed out Run #3 with no verdict.
  assert.ok(brief.includes("Time box"));
  assert.ok(brief.includes("Three break-checks"));
  assert.ok(brief.includes("Stop then recover"));
  assert.ok(brief.includes("Draft across tuck"));
  assert.ok(brief.includes("Hand-off"));
  assert.ok(brief.includes("~/.pi"));
  assert.ok(brief.includes("~/.config/opencode"));
  assert.ok(brief.includes("printenv"));
  assert.ok(brief.includes("graft mcp token create"));
  assert.match(brief, /about five minutes/);
  assert.ok(brief.includes("mac-soak-grid.png"));
  assert.ok(brief.includes("/tmp/soak-artifacts/screenshots"));
  assert.ok(brief.includes(QA_RESULT_MARKER));
  assert.ok(brief.includes("/tmp/ui-open.png"));
});

test("the QA fallback pass asks for the verdict alone, from the runner's own facts", () => {
  const fallback = buildQaFallbackBrief({
    site: "https://openlibrary.org",
    model: "google/gemini-4-hydrogen",
    thinking: "medium",
    phaseSummary: [{ name: "phase4-site-abilities-mcp", ok: false, error: "timeout" }],
    screenshots: ["/tmp/ui-open.png"],
  });
  assert.ok(fallback.includes("ran out of time"));
  assert.ok(fallback.includes("phase4-site-abilities-mcp"));
  assert.ok(fallback.includes(QA_RESULT_MARKER));
  assert.ok(fallback.includes("No tool calls"));
  assert.equal(fallback.includes("Time box"), false);
});

test("MCP JSON-RPC line and Streamable HTTP parsers + live mock HTTP round-trip", async () => {
  const lines = parseJsonRpcLines('not-json\n{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].result.ok, true);

  const sse = parseMcpHttpResponse(
    200,
    "text/event-stream",
    'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n\n',
  );
  assert.deepEqual(sse.result, { tools: [] });

  const server = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer test-token") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const msg = JSON.parse(raw);
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { method: msg.method } }));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  try {
    const unauth = createHttpMcpClient({ url: `http://127.0.0.1:${port}/mcp` });
    const denied = await unauth.post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(denied.status, 401);

    const client = createHttpMcpClient({
      url: `http://127.0.0.1:${port}/mcp`,
      token: "test-token",
    });
    const init = await client.request("initialize", {});
    assert.equal(init.method, "initialize");
    assert.equal(client.getSessionId(), "sess-1");
    await client.close();
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("MCP stdio client live mock round-trip", async () => {
  const stdio = createStdioMcpClient({
    command: process.execPath,
    args: [
      "-e",
      'process.stdin.on("data",d=>{for(const l of d.toString().split("\\n"))if(l.trim()){const m=JSON.parse(l);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{echo:m.method}})+"\\n")}})',
    ],
  });
  try {
    const res = await stdio.request("tools/list", {});
    assert.equal(res.echo, "tools/list");
  } finally {
    await stdio.close();
  }
});

test("raw QA shell streams never land in the uploaded artifacts folder", async () => {
  // Run #3: raw OpenCode tool output (14 secret/token matches) sat inside outDir, so the leak
  // guard rightly blocked every screenshot. The stream now lives in a private temp dir.
  const runner = await readFile(join(REPO_ROOT, "scripts", "mac-soak", "opencode-run.mjs"), "utf8");
  assert.equal(
    /writeFile\(\s*join\(\s*outDir\s*,\s*["']qa-opencode\.jsonl/.test(runner),
    false,
    "qa-opencode.jsonl must never be written to outDir",
  );
  assert.match(runner, /privateQaDir\(\)/);
  assert.ok(runner.includes('join(privateDir, "qa-opencode.jsonl")'));
  // The answer may be quoted in the report, so it is redacted on the way into the artifacts.
  assert.match(runner, /redactText\(parsed\.answer, collectLiteralSecrets\(\)\)/);
  assert.match(runner, /GRAFT_SOAK_PRIVATE_DIR/);
  assert.ok(runner.includes("tmpdir()"));

  const phaseQa = await readFile(join(REPO_ROOT, "scripts", "mac-soak", "phase-qa.mjs"), "utf8");
  assert.equal(phaseQa.includes("qa-opencode.jsonl"), false);

  const yml = await readFile(join(REPO_ROOT, ".github", "workflows", "mac-soak.yml"), "utf8");
  assert.match(yml, /GRAFT_SOAK_PRIVATE_DIR/);
  const cleanup = yml.slice(
    yml.indexOf("Clean up temporary auth"),
    yml.indexOf("Pre-upload leak guard"),
  );
  assert.match(cleanup, /if:\s*always\(\)/);
  assert.match(cleanup, /rm -rf .*mac-soak-private/);
  // The guard still gates the upload on outDir alone.
  assert.ok(yml.indexOf("leak-guard.mjs") < yml.indexOf("actions/upload-artifact@v4"));
  assert.match(yml, /--redact --fail-on-leak/);
  // A failing run reports the private stream's size, never its text.
  const diagnostics = yml.slice(
    yml.indexOf("Show crash diagnostics"),
    yml.indexOf("Clean up temporary auth"),
  );
  assert.match(diagnostics, /wc -c < "\$stream"/);
  assert.equal(diagnostics.includes('cat "$stream"'), false);
});

test("mac-soak.yml passes zero-tunnel, trigger, OpenCode and dual-secret static guards", async () => {
  const yml = await readFile(join(REPO_ROOT, ".github", "workflows", "mac-soak.yml"), "utf8");
  assert.match(yml, /^\s*workflow_dispatch:/m);
  assert.doesNotMatch(yml, /^\s*(pull_request|push|schedule):/m);
  for (const banned of ["bore", "tmate", "ngrok", "sshd", "sleep "]) {
    assert.equal(yml.toLowerCase().includes(banned), false, `workflow must not contain ${banned}`);
  }
  assert.match(yml, /runs-on:\s*macos-26/);
  assert.match(yml, /timeout-minutes:\s*90/);
  assert.match(yml, /suite:/);
  assert.match(yml, /second_mcp_site/);
  assert.match(yml, /--second-site/);
  assert.match(yml, /--suite/);
  assert.match(yml, /mac-soak-private/);
  assert.match(yml, /Google Chrome for Testing/);
  assert.match(yml, /opencode\.ai\/v2\/install/);
  assert.match(yml, /auth import/);
  assert.match(yml, /OPENCODE_AUTH_JSON/);
  assert.match(yml, /GEMINI_API_KEY/);
  assert.match(yml, /qa_model/);
  assert.match(yml, /default:\s*opencode-go\/deepseek-v4\.1-flash#high/);
  assert.match(yml, /--qa-model/);
  assert.match(yml, /filmstrip/);

  const cleanup = yml.slice(
    yml.indexOf("Clean up temporary auth"),
    yml.indexOf("Pre-upload leak guard"),
  );
  assert.match(cleanup, /if:\s*always\(\)/);
  assert.ok(cleanup.includes("$HOME/.pi/agent/auth.json"));
  assert.ok(cleanup.includes("$HOME/.local/share/opencode"));
  assert.ok(cleanup.includes("$HOME/.config/opencode"));
  assert.ok(cleanup.includes("$HOME/.local/state/opencode"));

  const leakIdx = yml.indexOf("leak-guard.mjs");
  const uploadIdx = yml.indexOf("actions/upload-artifact@v4");
  assert.ok(leakIdx > 0 && uploadIdx > leakIdx, "leak-guard must run before upload-artifact");

  const qaSource = await readFile(join(REPO_ROOT, "scripts", "mac-soak", "phase-qa.mjs"), "utf8");
  assert.equal(qaSource.includes("generativelanguage.googleapis.com"), false);
  assert.equal(qaSource.includes("x-goog-api-key"), false);
});

test("real-sites roster covers big production sites and block detection is honest", () => {
  const roster = REAL_SITES.map((site) => site.url).join(" ");
  for (const host of [
    "amazon.com",
    "youtube.com",
    "github.com/trending",
    "news.ycombinator.com",
    "en.wikipedia.org/wiki/Apollo_11",
    "reddit.com/r/programming",
    "stackoverflow.com/questions",
    "imdb.com/chart/top",
    "ebay.com",
    "bbc.com/news",
    "openlibrary.org",
    "pypi.org/project/requests",
    "npmjs.com/package/react",
  ]) {
    assert.ok(roster.includes(host), `roster must include ${host}`);
  }
  assert.equal(roster.includes("example.com"), false, "main roster must not use example.com");
  assert.equal(findRealSite("https://www.amazon.com")?.slug, "amazon");
  assert.equal(findRealSite("https://www.youtube.com/watch?v=1")?.slug, "youtube");
  assert.equal(siteHost("https://www.npmjs.com/package/react"), "npmjs.com");

  const amazon = detectSiteBlock({
    url: "https://www.amazon.com",
    title: "Amazon.com",
    text: "Enter the characters you see below Sorry, we just need to make sure you're not a robot.",
    status: 200,
  });
  assert.equal(amazon.blocked, true);
  assert.equal(amazon.reason, "amazon-robot-check");
  assert.ok(amazon.evidence.length > 0);

  const cloudflare = detectSiteBlock({
    title: "Just a moment...",
    text: "Checking your browser before accessing the site.",
    status: 200,
  });
  assert.equal(cloudflare.blocked, true);
  assert.equal(cloudflare.reason, "cloudflare-challenge");

  const captcha = detectSiteBlock({ text: "Please verify you are human to continue", status: 200 });
  assert.equal(captcha.blocked, true);
  assert.equal(captcha.reason, "captcha");

  for (const status of [403, 429, 503]) {
    const hit = detectSiteBlock({ status });
    assert.equal(hit.blocked, true);
    assert.equal(hit.reason, `http-${status}`);
  }

  const wiki = detectSiteBlock({
    url: "https://en.wikipedia.org/wiki/Apollo_11",
    title: "Apollo 11 - Wikipedia",
    text: "Apollo 11 was the American spaceflight that first landed humans on the Moon.",
    status: 200,
  });
  assert.equal(wiki.blocked, false);
  assert.equal(wiki.reason, null);
});

test("filmstrip plans a 4-column contact sheet, picks frames and handles dry-run", async () => {
  const plan = planGrid(["a.png", "b.png", "c.png", "d.png", "e.png"]);
  assert.equal(plan.columns, 4);
  assert.equal(plan.rows, 2);
  assert.equal(plan.frameCount, 5);
  assert.equal(plan.width, 480 * 4);
  assert.equal(plan.height, 2 * (300 + 30));
  assert.equal(planGrid(Array.from({ length: 20 }, (_, i) => `${i}.png`)).frameCount, 16);
  assert.equal(planGrid([]).rows, 0);

  const spread = orderFilmstripFrames(
    [
      "cursor-box-a.png",
      "cursor-box-b.png",
      "cursor-box-c.png",
      "site-amazon.png",
      "site-hacker-news.png",
      "site-actions-github-trending.png",
      "post-features.png",
    ],
    4,
  );
  assert.equal(spread.length, 4);
  assert.ok(spread.includes("site-amazon.png"));
  assert.ok(spread.includes("site-actions-github-trending.png"));
  assert.ok(spread.includes("cursor-box-a.png"));

  const root = await mkdtemp(join(tmpdir(), "mac-soak-film-"));
  const dir = join(root, "screenshots");
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(join(dir, "one.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(dir, "one-cdp.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(dir, "mac-soak-grid.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const names = await collectFilmstripFrames(dir);
    assert.deepEqual(names, ["one.png"]);
    const html = buildFilmstripHtml({ plan: planGrid(names), dir });
    assert.ok(html.includes("one.png"));
    assert.ok(html.includes("repeat(4, 1fr)"));

    const dry = await buildFilmstrip({ outDir: root, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.skipped, true);
    assert.equal(dry.grid, null);

    const emptyRoot = await mkdtemp(join(tmpdir(), "mac-soak-film-empty-"));
    try {
      const empty = await buildFilmstrip({ outDir: emptyRoot });
      assert.equal(empty.ok, true);
      assert.equal(empty.reason, "no-frames");
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runMacSoak dry-run and isolated phase-failure mock produce the full Pass-1 report", async () => {
  const out = await mkdtemp(join(tmpdir(), "mac-soak-dry-"));
  try {
    const opts = parseSoakArgs(["--out", out, "--dry-run", "--qa", "true"]);
    assert.equal(opts.dryRun, true);
    assert.equal(opts.qaModel, DEFAULT_QA_MODEL);
    const dry = await runMacSoak(["--out", out, "--dry-run", "--qa", "true"]);
    assert.equal(dry.ok, true);
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.suite, "comprehensive");
    assert.equal(dry.phases.length, 9);
    assert.ok(dry.phases.some((phase) => phase.name === "phase2-cursor-box"));
    assert.ok(dry.phases.some((phase) => phase.name === "phase4-site-abilities-mcp"));
    assert.ok(dry.phases.some((phase) => phase.name === "phase6-real-big-sites"));
    assert.ok(dry.phases.some((phase) => phase.name === "phase6b-macos-ux-resilience"));
    assert.ok(dry.phases.some((phase) => phase.name === "phase8-filmstrip"));
    const report = await readFile(join(out, "mac-soak-report.md"), "utf8");
    assert.ok(report.includes("# Graft macOS Soak Report"));
    assert.ok(report.includes("phase6-real-big-sites"));
    assert.ok(report.includes("Autonomous QA (OpenCode Go)"));
    assert.ok(report.includes("P0 / P1 / P2"));
    assert.ok(report.includes("Graft Spend"));
    assert.ok(report.includes("Leaked tabs"));
    const spend = JSON.parse(await readFile(join(out, "spend.json"), "utf8"));
    assert.equal(spend.inrPerUsd, 96);

    const mockOut = await mkdtemp(join(tmpdir(), "mac-soak-mock-"));
    try {
      const mock = await runMacSoak(["--out", mockOut, "--qa", "false"], {
        phases: [
          { name: "p1", timeoutMs: 5000, run: async () => ({ ok: true }) },
          {
            name: "p2-fail",
            timeoutMs: 5000,
            run: async () => {
              throw new Error("boom");
            },
          },
          { name: "p3-after", timeoutMs: 5000, run: async () => ({ ok: true }) },
        ],
      });
      assert.equal(mock.ok, false);
      assert.equal(mock.phases.length, 4);
      assert.equal(mock.phases[1].ok, false);
      assert.equal(mock.phases[2].ok, true);
      assert.equal(mock.phases[3].name, "phase9-qa-spend");
    } finally {
      await rm(mockOut, { recursive: true, force: true });
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("spawnWithLogFile hands spawn a real descriptor and appends stdout and stderr", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mac-soak-fd-"));
  try {
    const logPath = join(dir, "child.log");
    const script = 'process.stdout.write("stdout-line\\n");process.stderr.write("stderr-line\\n")';
    const { child, closeLog } = spawnWithLogFile(process.execPath, ["-e", script], { logPath });
    assert.equal(existsSync(logPath), true, "the log file exists before spawn returns");
    const code = await new Promise((done) => child.once("close", done));
    closeLog();
    closeLog();
    assert.equal(code, 0);
    const first = await readFile(logPath, "utf8");
    assert.match(first, /stdout-line/);
    assert.match(first, /stderr-line/);
    const again = spawnWithLogFile(process.execPath, ["-e", 'process.stdout.write("appended")'], {
      logPath,
    });
    await new Promise((done) => again.child.once("close", done));
    again.closeLog();
    assert.match(await readFile(logPath, "utf8"), /stdout-line[\s\S]*appended/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mac-soak never passes a write stream where spawn wants a file descriptor", async () => {
  const source = await readFile(join(REPO_ROOT, "scripts", "mac-soak", "cli-exec.mjs"), "utf8");
  assert.equal(source.includes("createWriteStream("), false);
  assert.ok(source.includes("openSync(logPath"));
});

test("launchChrome names a missing Chrome binary instead of failing on stdio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mac-soak-launch-"));
  try {
    await assert.rejects(
      launchChrome({
        chromePath: join(dir, "no-chrome"),
        extensionDir: dir,
        profileDir: join(dir, "profile"),
        cdpPort: 9,
        logPath: join(dir, "chrome.log"),
      }),
      /Chrome binary not found/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a crash before phase one still writes crash.log and a partial report", async () => {
  const out = await mkdtemp(join(tmpdir(), "mac-soak-crash-"));
  try {
    const failure = new Error("TypeError [ERR_INVALID_ARG_VALUE]: the argument 'stdio' is invalid");
    await assert.rejects(
      runMacSoak(["--out", out, "--qa", "false"], {
        launchBrowser: async () => {
          throw failure;
        },
      }),
      /stdio/,
    );
    const crash = await readFile(join(out, "crash.log"), "utf8");
    assert.match(crash, /ERR_INVALID_ARG_VALUE/);
    assert.match(crash, /mac-soak\.test\.mjs/);
    const report = await readFile(join(out, "mac-soak-report.md"), "utf8");
    assert.match(report, /## Crash/);
    assert.match(report, /ERR_INVALID_ARG_VALUE/);
    const summary = JSON.parse(await readFile(join(out, "summary.json"), "utf8"));
    assert.equal(summary.crashed, true);
    assert.equal(summary.ok, false);
    assert.deepEqual(summary.phases, []);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("soak CLI contracts match the real commands: web search, attention and pool", () => {
  assert.deepEqual(READ_WEB_ARGS.search.slice(0, 2), ["crawl", "search"]);
  assert.equal(READ_WEB_ARGS.search.includes("--engine"), false);
  assert.ok(READ_WEB_ARGS.crawl.includes("--json"));

  assert.equal(attentionMatches({ entries: [{ routineId: "r1" }] }, "r1"), true);
  assert.equal(attentionMatches({ entries: [], failing: [{ routineId: "r1" }] }, "r1"), true);
  assert.equal(attentionMatches({ entries: [] }, "r1"), false);
  assert.equal(
    skipReasonOf({ lastRun: { state: "skipped", error: "SKIPPED: check false" } }),
    "check false",
  );
  assert.equal(skipReasonOf({ lastRun: { state: "failed", error: "boom" } }), null);
  // A queued or running run is not a finished one: checking attention too early was why the
  // failing watcher looked missing.
  assert.equal(runFinished({ lastRun: { state: "due" } }), false);
  assert.equal(runFinished({ lastRun: { state: "running" } }), false);
  assert.equal(runFinished({ lastRun: { state: "failed", error: "boom" } }), true);
  assert.equal(runFinished({ lastRun: { state: "skipped" } }), true);
  assert.equal(runFinished({}), false);

  assert.deepEqual(poolEntry({ ok: true, item: "u", value: { url: "u", title: "t" } }), {
    url: "u",
    value: { url: "u", title: "t" },
    ok: true,
  });
  assert.deepEqual(poolEntry({ ok: false, item: "u", error: "boom" }), {
    url: "u",
    value: {},
    ok: false,
  });
});

test("each phase reports the tabs it added, so a leak names its phase", () => {
  assert.deepEqual(tabDelta({ total: 3, nonUi: 1 }, { total: 5, nonUi: 3 }), {
    beforeTotal: 3,
    beforeNonUi: 1,
    afterTotal: 5,
    afterNonUi: 3,
    addedNonUi: 2,
    closedTotal: 0,
  });
  assert.equal(tabDelta({ total: 3, nonUi: 1 }, { total: 2, nonUi: 1 }).addedNonUi, 0);
  assert.equal(tabDelta({ total: 3, nonUi: 3 }, { total: 2, nonUi: 1 }).closedTotal, 1);
  assert.equal(tabDelta(undefined, { total: 1, nonUi: 0 }), null);
});

test("a failed phase3 cell keeps the CLI's own stdout and stderr", () => {
  const failed = cellReport(
    {
      code: 1,
      timedOut: false,
      stdout: "[ok] openTab\n",
      stderr: "UNSUPPORTED: NEEDS_MODEL: page.observe needs a model",
    },
    undefined,
    false,
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /NEEDS_MODEL/);
  assert.match(failed.stdout, /openTab/);
  assert.equal(failed.detail, undefined);
  const passed = cellReport({ code: 0, stdout: "", stderr: "" }, { values: 1 }, true);
  assert.deepEqual(passed, { ok: true, exitCode: 0, detail: { values: 1 } });
  assert.equal(cellReport({ code: 0 }, { values: 1 }, false).ok, false);
  assert.equal(
    cellReport({ code: 124, timedOut: true, stdout: "", stderr: "" }, undefined, false).timedOut,
    true,
  );
});

test("parseTrailingJson reads the cell value after its log lines, not the first brace", () => {
  assert.deepEqual(parseTrailingJson('[ok] clicked\n{"detail":1}\n'), { detail: 1 });
  assert.deepEqual(parseTrailingJson('[ok] {"note":"x"}\n{"detail":2}'), { detail: 2 });
  assert.deepEqual(parseTrailingJson('[\n  {"a":1}\n]\n'), [{ a: 1 }]);
  assert.equal(parseTrailingJson("no json here"), undefined);
  assert.equal(parseTrailingJson(""), undefined);
});
