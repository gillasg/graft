import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { redactText, scanDirectory, scanTextForLeaks } from "./leak-guard.mjs";
import {
  createHttpMcpClient,
  createStdioMcpClient,
  parseJsonRpcLines,
  parseMcpHttpResponse,
} from "./mcp-client.mjs";
import { parseSoakArgs, runMacSoak } from "./run.mjs";
import {
  INR_PER_USD,
  aggregateSpend,
  calculateCostUsd,
  formatSpendMarkdown,
  normalizeGeminiUsage,
} from "./spend.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("leak-guard catches literal keys, common token patterns, skips PNGs, and redacts cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mac-soak-leak-"));
  try {
    const literal = "my-super-secret-gemini-value-987654";
    const googlePattern = "AIzaSyD-1234567890abcdefghij123456";
    const bearerPattern = "Bearer graft_mcp_abc123def456ghi789";
    await writeFile(join(dir, "clean.json"), '{"ok":true,"status":"pass"}\n', "utf8");
    await writeFile(
      join(dir, "dirty.log"),
      `key=${literal}\ngoogle=${googlePattern}\nauth=${bearerPattern}\n`,
      "utf8",
    );
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      Buffer.from(literal, "utf8"),
    ]);
    await writeFile(join(dir, "shot.png"), pngBytes);

    const first = await scanDirectory(dir, { literalSecrets: [literal], redact: true });
    assert.equal(first.ok, false);
    assert.equal(first.skippedBinary, 1);
    assert.equal(first.scannedFiles, 2);
    const patterns = first.findings.map((f) => f.pattern);
    assert.ok(patterns.includes("literal-secret"));
    assert.ok(patterns.includes("google-api-key"));
    assert.ok(patterns.includes("bearer-token"));

    const second = await scanDirectory(dir, { literalSecrets: [literal], redact: false });
    assert.equal(second.ok, true);
    assert.equal(second.findings.length, 0);
    const redactedContent = await readFile(join(dir, "dirty.log"), "utf8");
    assert.equal(redactedContent.includes(literal), false);
    assert.equal(scanTextForLeaks(redactText(bearerPattern)).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("spend calculator computes exact USD and INR with cached tokens", () => {
  const usd = calculateCostUsd(
    { input: 1_000_000, cached: 1_000_000, output: 100_000 },
    "google/gemini-4-hydrogen",
  );
  // 1.50 + 0.075 + 0.75 = 2.325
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
    qaCalls: [gemini],
    inrRate: INR_PER_USD,
  });
  assert.equal(summary.inrPerUsd, 96);
  assert.equal(summary.total.input, 2500);
  assert.equal(summary.total.cached, 1000);
  assert.equal(summary.total.output, 600);
  assert.ok(summary.total.costInr > 0);
  const md = formatSpendMarkdown(summary);
  assert.ok(md.includes("₹96/$"));
  assert.ok(md.includes("QA Vision Audit"));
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
    req.on("data", (c) => {
      raw += c;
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

test("mac-soak.yml workflow passes zero-tunnel, trigger, and secret-safety static guards", async () => {
  const yml = await readFile(join(REPO_ROOT, ".github", "workflows", "mac-soak.yml"), "utf8");
  assert.match(yml, /^\s*workflow_dispatch:/m);
  assert.doesNotMatch(yml, /^\s*(pull_request|push|schedule):/m);
  for (const banned of ["bore", "tmate", "ngrok", "sshd", "sleep "]) {
    assert.equal(yml.toLowerCase().includes(banned), false, `workflow must not contain ${banned}`);
  }
  assert.match(yml, /runs-on:\s*macos-26/);
  assert.match(yml, /timeout-minutes:\s*45/);
  assert.match(yml, /Google Chrome for Testing/);
  assert.match(yml, /auth\.json/);
  assert.match(yml, /leak-guard\.mjs/);
  const leakIdx = yml.indexOf("leak-guard.mjs");
  const uploadIdx = yml.indexOf("actions/upload-artifact@v4");
  assert.ok(leakIdx > 0 && uploadIdx > leakIdx, "leak-guard must run before upload-artifact");
});

test("runMacSoak dry-run and isolated phase-failure mock produce complete report and JSON", async () => {
  const out = await mkdtemp(join(tmpdir(), "mac-soak-dry-"));
  try {
    const opts = parseSoakArgs(["--out", out, "--dry-run", "--qa", "true"]);
    assert.equal(opts.dryRun, true);
    const dry = await runMacSoak(["--out", out, "--dry-run", "--qa", "true"]);
    assert.equal(dry.ok, true);
    assert.equal(dry.mode, "dry-run");
    const report = await readFile(join(out, "mac-soak-report.md"), "utf8");
    assert.ok(report.includes("# Graft macOS Soak Report"));
    assert.ok(report.includes("Spend Summary"));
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
      assert.equal(mock.phases[3].name, "phase6-qa-spend");
    } finally {
      await rm(mockOut, { recursive: true, force: true });
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
