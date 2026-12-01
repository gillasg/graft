import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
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

/** The last complete JSON value in a cell's log: its value is printed after the log lines. */
export function parseTrailingJson(text) {
  const source = String(text ?? "");
  const starts = [];
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{" || char === "[") starts.push(index);
  }
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(source.slice(starts[index]));
    } catch {
      // An earlier brace may still open a complete value.
    }
  }
  return undefined;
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

/**
 * Spawn with stdout and stderr appended to a log file through a real descriptor. A
 * `fs.createWriteStream` cannot be handed to `spawn`: it opens asynchronously, so its `fd` is
 * still `null` when `spawn` validates `stdio` (Node throws ERR_INVALID_ARG_VALUE). `openSync`
 * gives a numeric descriptor the child inherits at once.
 */
export function spawnWithLogFile(command, args, options = {}) {
  const { logPath, ...spawnOptions } = options;
  const logFd = openSync(logPath, "a");
  let closed = false;
  const closeLog = () => {
    if (closed) return;
    closed = true;
    try {
      closeSync(logFd);
    } catch {
      // Already closed: cleanup never throws.
    }
  };
  try {
    const child = spawn(command, args, { ...spawnOptions, stdio: ["ignore", logFd, logFd] });
    return { child, closeLog };
  } catch (error) {
    closeLog();
    throw error;
  }
}

function logTail(logPath, bytes = 1200) {
  try {
    return readFileSync(logPath, "utf8").slice(-bytes).trim();
  } catch {
    return "";
  }
}

function assertPath(path, label) {
  if (!existsSync(path)) throw new Error(`${label} not found: ${path}`);
}

/** Chrome writes its own reason for dying into the log, so every failure carries the tail. */
async function waitForCdp(child, cdpPort, logPath, timeoutMs = 45_000) {
  let spawnError;
  child.once("error", (error) => {
    spawnError = error;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError)
      throw new Error(`Chrome could not start: ${spawnError.message}\n${logTail(logPath)}`);
    if (child.exitCode !== null) {
      throw new Error(
        `Chrome exited with code ${child.exitCode} before DevTools answered on port ${cdpPort}.\n${logTail(logPath)}`,
      );
    }
    const ready = await fetch(`http://127.0.0.1:${cdpPort}/json/version`)
      .then((res) => (res.ok ? res.json() : undefined))
      .catch(() => undefined);
    if (ready) return ready;
    await delay(Math.min(1000, Math.max(50, deadline - Date.now())));
  }
  throw new Error(
    `Chrome DevTools did not answer on port ${cdpPort} within ${timeoutMs} ms.\n${logTail(logPath)}`,
  );
}

function chromeArgs(extensionDir, profileDir, cdpPort) {
  return [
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
}

export async function launchChrome({ chromePath, extensionDir, profileDir, cdpPort, logPath }) {
  assertPath(chromePath, "Chrome binary");
  assertPath(extensionDir, "Graft extension folder");
  await mkdir(profileDir, { recursive: true });
  await mkdir(dirname(logPath), { recursive: true });
  const { child, closeLog } = spawnWithLogFile(
    chromePath,
    chromeArgs(extensionDir, profileDir, cdpPort),
    {
      logPath,
    },
  );
  try {
    const version = await waitForCdp(child, cdpPort, logPath);
    return { proc: child, version, close: () => stopProcess(child, closeLog) };
  } catch (error) {
    await terminateChild(child);
    closeLog();
    throw error;
  }
}

async function terminateChild(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  child.kill("SIGTERM");
  await waitFor(() => Promise.resolve(child.exitCode !== null), 5000, 200);
  if (child.exitCode === null) child.kill("SIGKILL");
  await waitFor(() => Promise.resolve(child.exitCode !== null), 5000, 200);
}

async function stopProcess(child, closeLog) {
  await terminateChild(child);
  closeLog();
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
