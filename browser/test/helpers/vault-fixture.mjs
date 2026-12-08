// The shared fixture behind the password-save end-to-end tests: a local fixture site, a fake vault
// recording every save, the built extension loaded into real Chrome, the bridge CLI, and the CDP
// connections used to answer a hand-off and to collect evidence when one stalls. Split out of
// vault-save.e2e.test.mjs so the scenarios can run in parallel shards without each of them paying
// for the others; every scenario and assertion is the same, only the file that holds it changed.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import WebSocket from "ws";
import { fakeVault, NEW, SAVED, vaultRoutes } from "../vault-site.mjs";
import { chromePort } from "./chrome-port.mjs";

const chromePath =
  process.env.CHROME_PATH ??
  resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe");
const extension = resolve("apps/extension/build");
export const cli = resolve("apps/bridge/dist/cli.js");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const execRun = promisify(execFile);
// Only a failing run writes here; CI uploads the folder when the job fails.
const outputDir = fileURLToPath(new URL("../test-output/", import.meta.url));
const workerLogs = [];
let workerCdp;

// Skipped unless a real Chrome, the built extension and the built CLI are all present, or the run
// insists on them (REQUIRE_E2E=1 on CI).
export const vaultSkip =
  !process.env.REQUIRE_E2E &&
  (!existsSync(chromePath) || !existsSync(extension) || !existsSync(cli));

// What a page says about the hand-off and the cursor, read from its own main world.
const PROBE = `(() => {
  const cursor = [...document.documentElement.children].find((n) => n.style.zIndex === "2147483647" && n.style.contain === "strict");
  const ask = document.querySelector('[data-v-7f3a2c1e="ask"]');
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    handoff: ask ? "ask" : null,
    cursor: Boolean(cursor),
    cursorText: cursor ? String(cursor.innerText ?? "").slice(0, 300) : "",
    passwordFields: document.querySelectorAll("input[type=password]").length,
  };
})()`;

// What the worker knows: every tab and window, which targets hold a debugger, and the engine's
// own rolling log, which says how far a hand-off or a vault save got.
const WORKER_STATE = `(async () => {
  const tabs = await chrome.tabs.query({});
  const windows = await chrome.windows.getAll({});
  const debuggerTargets = await chrome.debugger.getTargets().catch(() => []);
  return {
    tabs: tabs.map((tab) => ({
      id: tab.id,
      windowId: tab.windowId,
      active: tab.active,
      status: tab.status,
      url: tab.url,
      title: tab.title,
    })),
    windows: windows.map((window) => ({
      id: window.id,
      focused: window.focused,
      state: window.state,
      type: window.type,
    })),
    debuggerTargets: debuggerTargets.map((target) => ({
      id: target.id,
      tabId: target.tabId,
      attached: target.attached,
      type: target.type,
      url: target.url,
    })),
    engineLog: typeof globalThis.__uxEngineDebug === "function" ? globalThis.__uxEngineDebug() : [],
  };
})()`;

export const run = async (...args) => {
  try {
    return await execRun(...args);
  } catch (error) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join("\n");
    if (detail) error.message = `${error.message}\n${detail}`;
    throw error;
  }
};

export const result = (stdout, marker) => {
  const found = new RegExp(marker + " (.*)").exec(stdout);
  assert.ok(found, stdout);
  return JSON.parse(found[1]);
};

// Runs `body` against a live fixture and always tears the browser, bridge, site and temporary
// folders down. `body` gets the save helpers the scenarios share:
//   cell(code, session)       one bridge REPL cell; a password in its output fails the run
//   sub(name, fn)             t.test() unless VAULT_ONLY names another scenario
//   writes / savedLogins      what the fake vault received so far
//   noWrites                  asserts the vault received nothing
//   fillAndSubmit(target,s)   the email+password+submit cell for a fixture page
//   url(path)                 a fixture URL
export async function withVaultFixture(t, body) {
  const home = await mkdtemp(join(tmpdir(), "vault-home-"));
  const vault = await fakeVault(home);
  const env = {
    ...process.env,
    ...vault.env,
    BROWSER_USE_EXTENSION_HOME: home,
    SITE_TO_API_HOME: join(home, "site-to-api"),
  };
  const site = createServer((request, response) => {
    if (vaultRoutes(request, response)) return;
    response.setHeader("content-type", "text/html");
    response.end("<title>Fixture</title><p>fixture</p>");
  });
  await new Promise((done) => site.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${site.address().port}`;
  const url = (path) => base + path;
  const bridge = spawn(process.execPath, [cli, "serve"], { env, stdio: "ignore" });
  const profile = await mkdtemp(join(tmpdir(), "vault-chrome-"));
  let chrome;
  try {
    chrome = spawn(
      chromePath,
      [
        `--user-data-dir=${profile}`,
        "--remote-debugging-port=0",
        `--load-extension=${extension}`,
        `--disable-extensions-except=${extension}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--headless=new",
        ...(process.platform === "linux" && process.env.CI ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    await connectExtension(profile, env);

    const cell = async (code, session = "vault") => {
      const answer = await run(
        process.execPath,
        [cli, "repl", "--session", session, "--timeout", "60000", code],
        { env },
      );
      // A password never reaches the output of a run, whatever the page did.
      for (const secret of [NEW.password, SAVED.password, "fake-stale-Passw0rd!"])
        assert.ok(!answer.stdout.includes(secret), "a password reached the output");
      return answer;
    };
    // VAULT_ONLY=<part of a name> runs just that page while a fixture is being worked on.
    const focused = process.env.VAULT_ONLY;
    const sub = (name, fn) =>
      focused && !name.includes(focused) ? Promise.resolve() : t.test(name, fn);
    const writes = async () => (await vault.read()).writes;
    const savedLogins = async () =>
      (await writes()).map((write) => ({
        username: write.item.login?.username,
        password: write.item.login?.password,
        host: new URL(write.item.login?.uris?.[0]?.uri ?? "http://x").hostname,
      }));
    const noWrites = async () => {
      // The submitting click waits for the page's answer, so the decision is made when it returns.
      await sleep(500);
      assert.deepEqual(await writes(), []);
    };
    const fillAndSubmit = (
      target,
      submit = "await page.getByRole('button', { name: 'Continue' }).click()",
    ) => `
        page = await browser.openTab(${JSON.stringify(target)}, { newTab: true });
        await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
        await page.locator("#password").fill(${JSON.stringify(NEW.password)});
        ${submit};
        await page.title()`;

    return await body({
      cell,
      sub,
      writes,
      savedLogins,
      noWrites,
      fillAndSubmit,
      url,
      base,
      vault,
      home,
      env,
      profile,
    });
  } finally {
    chrome?.kill();
    bridge.kill();
    site.close();
    await sleep(300);
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => {},
    );
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => {},
    );
  }
}

export async function waitFor(check, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      return await check();
    } catch (error) {
      last = error;
      await sleep(250);
    }
  }
  throw last ?? new Error("timed out");
}

/** The page targets already showing `target`, so the hand-off watcher only takes a new one. */
export async function handoffTargets(profile, target) {
  const port = await chromePort(profile);
  const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
    response.json(),
  );
  return new Set(
    tabs.filter((tab) => tab.type === "page" && tab.url === target).map((tab) => tab.id),
  );
}

// Answers the hand-off the way the cursor's Done does, from the page itself. `beforeDone` runs
// after the card is up and before Done, like a person unlocking their password manager first.
export async function answerHandoff(profile, target, beforeDone, known = new Set()) {
  const port = await chromePort(profile);
  const page = await waitFor(async () => {
    const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const found = tabs.find(
      (tab) => tab.type === "page" && tab.url === target && !known.has(tab.id),
    );
    if (!found) throw new Error("no fixture tab yet");
    return found;
  });
  const cdp = await connect(page.webSocketDebuggerUrl);
  try {
    await waitFor(async () => {
      // The cursor lives in a closed shadow root and the answer key is random per hand-off, so
      // find the real Done button through DevTools and click it like a person would.
      if ((await cursorDone(cdp)) === undefined) throw new Error("hand-off not shown yet");
    }, 20_000);
  } catch (error) {
    const evidence = await handoffEvidence({ port, target, page, cdp }).catch((failure) => ({
      failure: String(failure?.stack ?? failure),
    }));
    const summary = describeHandoffEvidence(evidence);
    console.error("HANDOFF FAILURE EVIDENCE\n" + summary);
    error.message = `${error.message}\n${summary}`;
    throw error;
  }
  await beforeDone?.();
  const button = await cursorDone(cdp);
  if (button === undefined) throw new Error("hand-off Done not found");
  const resolved = await cdp("DOM.resolveNode", { backendNodeId: button });
  const objectId = resolved.result?.object?.objectId;
  if (!objectId) throw new Error("hand-off Done not resolvable");
  await cdp("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: "function () { this.click(); }",
  });
}

/** The backend id of the cursor's Done button inside its closed shadow root, if it is up. */
async function cursorDone(cdp) {
  const document = await cdpCall(cdp, "DOM.getDocument", { depth: -1, pierce: true });
  const found = findButton(document.result?.root, false);
  return found?.backendNodeId;
}

function findButton(node, inCursor) {
  if (!node) return undefined;
  const attributes = node.attributes ?? [];
  const pair = (name) => {
    const index = attributes.indexOf(name);
    return index >= 0 ? attributes[index + 1] : undefined;
  };
  const here = inCursor || pair("data-v-7f3a2c1e") === "ask";
  if (here && node.nodeName === "BUTTON" && (pair("class") ?? "").split(/\s+/).includes("done"))
    return node;
  for (const child of node.children ?? []) {
    const hit = findButton(child, here);
    if (hit) return hit;
  }
  for (const root of node.shadowRoots ?? []) {
    const hit = findButton(root, here);
    if (hit) return hit;
  }
  return undefined;
}

/** Everything a stalled hand-off should show: the watched page, every other page, the worker. */
async function handoffEvidence({ port, target, page, cdp }) {
  await mkdir(outputDir, { recursive: true });
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((response) => response.json())
    .catch(() => []);
  const targetsPath = join(outputDir, "handoff-targets.json");
  await writeFile(targetsPath, JSON.stringify(targets, null, 2));
  const watched = {
    id: page.id,
    url: page.url,
    probe: await probePage(cdp),
  };
  const screenshot = await cdpCall(cdp, "Page.captureScreenshot", { format: "png" }).catch(
    () => undefined,
  );
  if (screenshot?.result?.data)
    await writeFile(
      join(outputDir, `handoff-watched-${page.id}.png`),
      Buffer.from(screenshot.result.data, "base64"),
    );
  const pages = [];
  for (const item of targets.filter((entry) => entry.type === "page")) {
    const connection = item.id === page.id ? cdp : connect(item.webSocketDebuggerUrl);
    if (!connection) continue;
    const found = await probePage(connection);
    pages.push({ id: item.id, url: item.url, title: item.title, probe: found });
    if (item.id !== page.id) {
      const shot = await cdpCall(connection, "Page.captureScreenshot", { format: "png" }).catch(
        () => undefined,
      );
      if (shot?.result?.data)
        await writeFile(
          join(outputDir, `handoff-page-${item.id}.png`),
          Buffer.from(shot.result.data, "base64"),
        );
    }
  }
  const worker = workerCdp
    ? await cdpCall(
        workerCdp,
        "Runtime.evaluate",
        { expression: WORKER_STATE, awaitPromise: true, returnByValue: true },
        10_000,
      ).catch((failure) => ({ error: { message: String(failure?.message ?? failure) } }))
    : { error: { message: "no worker connection" } };
  const evidence = {
    at: new Date().toISOString(),
    target,
    watched,
    pages,
    worker,
    workerConsole: workerLogs,
  };
  await writeFile(join(outputDir, "handoff-diagnostics.json"), JSON.stringify(evidence, null, 2));
  return evidence;
}

function describeHandoffEvidence(evidence) {
  if (evidence.failure) return `diagnostics failed: ${evidence.failure}`;
  const state = evidence.worker?.result?.result?.value ?? evidence.worker?.error ?? {};
  const lines = [
    `wanted ${evidence.target}`,
    `watched ${evidence.watched.id} hand-off=${JSON.stringify(evidence.watched.probe?.handoff)} cursor=${evidence.watched.probe?.cursor}`,
    `pages ${evidence.pages
      .map(
        (page) =>
          `${page.id} ${page.url} hand-off=${JSON.stringify(page.probe?.handoff)} cursor=${page.probe?.cursor}`,
      )
      .join(" | ")}`,
    `tabs ${(state.tabs ?? []).map((tab) => `${tab.id}:${tab.url}`).join(" | ")}`,
    `debugger ${(state.debuggerTargets ?? [])
      .map((target) => `${target.tabId ?? target.id}:${target.attached}`)
      .join(" | ")}`,
    `windows ${(state.windows ?? [])
      .map((window) => `${window.id}:${window.focused ? "focused" : "not-focused"}`)
      .join(" | ")}`,
    "engine log:",
    ...(state.engineLog ?? []).slice(-80).map((entry) => {
      const data = entry.data === undefined ? "" : ` ${JSON.stringify(entry.data)}`;
      return `  ${entry.at} ${entry.scope}/${entry.message}${data}`;
    }),
    "worker console:",
    ...evidence.workerConsole.slice(-40).map((entry) => `  ${entry.level ?? ""} ${entry.text}`),
  ];
  return lines.join("\n");
}

async function probePage(cdp) {
  const answer = await cdpCall(cdp, "Runtime.evaluate", {
    expression: PROBE,
    returnByValue: true,
  }).catch((failure) => ({ error: { message: String(failure?.message ?? failure) } }));
  return answer?.result?.result?.value ?? answer?.error ?? { probe: "failed" };
}

/** A diagnostic call never holds the failure report hostage to a wedged target. */
function cdpCall(cdp, method, params = {}, ms = 5_000) {
  return Promise.race([
    cdp(method, params),
    sleep(ms).then(() => ({ error: { message: `${method} timed out after ${ms} ms` } })),
  ]);
}

// Chrome only finds native hosts registered for the real browser, so the test answers the
// extension's bootstrap itself with what the native host returns (as bridge.e2e.test.mjs does).
async function connectExtension(profile, env) {
  const port = await chromePort(profile);
  const worker = await waitFor(async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const found = targets.find((item) => item.url.endsWith("/service-worker.js"));
    if (!found) throw new Error("no worker yet");
    return found;
  }, 60000);
  const reply = await nativeBootstrap(env);
  const cdp = await connect(worker.webSocketDebuggerUrl, rememberWorkerEvent);
  workerCdp = cdp;
  await cdp("Runtime.enable").catch(() => undefined);
  await cdp("Log.enable").catch(() => undefined);
  await waitFor(async () => {
    const ready = await cdp("Runtime.evaluate", {
      expression: "typeof chrome?.runtime?.id",
      returnByValue: true,
    });
    if (ready.result?.result?.value !== "string") throw new Error("worker not ready");
  });
  await cdp("Runtime.evaluate", {
    expression: `chrome.runtime.sendNativeMessage = (_host, request, callback) => callback(${JSON.stringify(reply)});`,
  });
  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  const browser = await connect(version.webSocketDebuggerUrl);
  await browser("Target.createTarget", { url: "about:blank" });
  await waitFor(async () => {
    const { stdout } = await run(process.execPath, [cli, "status"], { env });
    if (!/1 browser/.test(stdout)) throw new Error(stdout);
  }, 30_000);
  return cdp;
}

function nativeBootstrap(env) {
  return new Promise((resolveReply, reject) => {
    const host = spawn(
      process.execPath,
      [cli, "chrome-extension://dmlgohfphkbenjopdphcojgjeidlmajj/"],
      { env },
    );
    const chunks = [];
    host.stdout.on("data", (chunk) => chunks.push(chunk));
    host.on("error", reject);
    host.on("close", () => {
      const buffer = Buffer.concat(chunks);
      resolveReply(JSON.parse(buffer.subarray(4, 4 + buffer.readUInt32LE(0)).toString("utf8")));
    });
    const body = Buffer.from(
      JSON.stringify({
        kind: "native.bootstrap",
        protocolVersion: { major: 1, minor: 6 },
        clientInstanceId: "091b9308-1ee9-420e-b71f-a564a5a27701",
        browserRunId: "3ee7ba6e-5aad-4692-9e4e-fb4cff0964f8",
      }),
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    host.stdin.end(Buffer.concat([header, body]));
  });
}

function rememberWorkerEvent(message) {
  if (message.method === "Runtime.consoleAPICalled") {
    const text = (message.params?.args ?? [])
      .map((arg) => String(arg.value ?? arg.description ?? ""))
      .join(" ");
    workerLogs.push({
      at: Date.now(),
      kind: "console",
      level: message.params?.type,
      text: text.slice(0, 2000),
    });
  } else if (message.method === "Runtime.exceptionThrown") {
    const details = message.params?.exceptionDetails;
    workerLogs.push({
      at: Date.now(),
      kind: "exception",
      text: String(details?.exception?.description ?? details?.text ?? "").slice(0, 2000),
    });
  } else if (message.method === "Log.entryAdded") {
    const entry = message.params?.entry;
    workerLogs.push({
      at: Date.now(),
      kind: "log",
      level: entry?.level,
      text: String(entry?.text ?? "").slice(0, 2000),
    });
  }
  if (workerLogs.length > 500) workerLogs.shift();
}

function connect(url, onEvent) {
  const socket = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.id === undefined) {
      onEvent?.(message);
      return;
    }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const opened = new Promise((done) => socket.once("open", done));
  return async (method, params = {}) => {
    await opened;
    return new Promise((done) => {
      waiting.set(++id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
}
