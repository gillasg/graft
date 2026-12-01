import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_CLI = join(REPO_ROOT, "apps", "cli", "dist", "cli.js");

export function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

export async function waitFor(probe, timeoutMs = 30_000, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    await delay(Math.min(intervalMs, Math.max(50, deadline - Date.now())));
  }
  return undefined;
}

export function execAsync(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise((resolveDone) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveDone({ code: code ?? (timedOut ? 124 : 1), timedOut, stdout, stderr });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolveDone({ code: 1, timedOut: false, stdout, stderr: `${stderr}\n${err.message}` });
    });
    if (options.input !== undefined) child.stdin.write(options.input);
    child.stdin.end();
  });
}

export function resolveGraftCommand() {
  return process.env.GRAFT_CLI || DEFAULT_CLI;
}

export function runGraft(args, options = {}) {
  const cli = resolveGraftCommand();
  return execAsync(process.execPath, [cli, ...args], options);
}

/** One browser-code cell through `graft repl -` (code on stdin, so long cells never hit argv limits). */
export function runGraftCell(code, options = {}) {
  const args = [
    "repl",
    "-",
    "--session",
    options.session ?? "mac-soak",
    "--timeout",
    String(options.timeoutSec ?? 90),
  ];
  return runGraft(args, { ...options, input: code });
}

export function parseCellJson(result) {
  return parseTrailingJson(result?.stdout ?? "");
}

export function parseTrailingJson(text) {
  const start = text.indexOf("{");
  const arr = text.indexOf("[");
  const idx = start < 0 ? arr : arr < 0 ? start : Math.min(start, arr);
  if (idx < 0) return undefined;
  try {
    return JSON.parse(text.slice(idx));
  } catch {
    return undefined;
  }
}

export async function freeLocalPort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

export async function launchChrome({ chromePath, extensionDir, profileDir, cdpPort, logPath }) {
  await mkdir(dirname(logPath), { recursive: true });
  const logStream = createWriteStream(logPath, { flags: "a" });
  const args = [
    `--user-data-dir=${profileDir}`,
    `--load-extension=${extensionDir}`,
    `--disable-extensions-except=${extensionDir}`,
    "--silent-debugger-extension-api",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${cdpPort}`,
    "about:blank",
  ];
  const proc = spawn(chromePath, args, { stdio: ["ignore", logStream, logStream] });
  const ready = await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
      return res.ok ? res.json() : undefined;
    },
    45_000,
    1000,
  );
  if (!ready) {
    proc.kill("SIGTERM");
    throw new Error(`Chrome CDP did not become ready on port ${cdpPort}`);
  }
  return { proc, version: ready, close: () => stopProcess(proc, logStream) };
}

async function stopProcess(proc, logStream) {
  if (proc.exitCode === null) {
    proc.kill("SIGTERM");
    await waitFor(() => Promise.resolve(proc.exitCode !== null), 5000, 200);
    if (proc.exitCode === null) proc.kill("SIGKILL");
  }
  logStream?.end();
}

export async function cdpTargets(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  if (!res.ok) return [];
  return res.json();
}

export async function cdpCall(wsUrl, method, params = {}, timeoutMs = 15_000) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolveWs, reject) => {
    ws.addEventListener("open", () => resolveWs(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket error")), { once: true });
  });
  try {
    return await new Promise((resolveCall, reject) => {
      const id = 1;
      const timer = setTimeout(() => reject(new Error(`CDP timeout on ${method}`)), timeoutMs);
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== id) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
        else resolveCall(msg.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  } finally {
    ws.close();
  }
}
