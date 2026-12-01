// A hold-to-confirm button that ignores a normal click. The title becomes "held" only after
// the left button has been down for a second. Not run by the implementer. Needs Chrome,
// the extension build and the bridge CLI, or REQUIRE_E2E.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import WebSocket from "ws";
import { chromePort } from "./helpers/chrome-port.mjs";

const chromePath =
  process.env.CHROME_PATH ??
  resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe");
const extension = resolve("apps/extension/build");
const cli = resolve("apps/bridge/dist/cli.js");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const execFileAsync = promisify(execFile);
// A repl cell that throws prints its error on stdout and exits 1; keep that output in the failure.
const run = (...args) =>
  execFileAsync(...args).catch((error) => {
    error.message += `\nstdout:\n${error.stdout ?? ""}\nstderr:\n${error.stderr ?? ""}`;
    throw error;
  });

const page = `<!doctype html><title>hold</title>
<button id="hold">Hold to confirm</button>
<script>
  const button = document.querySelector("#hold");
  const seen = window.__hold = {downs: 0, ups: 0, clicks: 0, dwell: 0};
  let timer = 0, downAt = -1;
  button.addEventListener("mousedown", () => {
    seen.downs += 1;
    downAt = performance.now();
    timer = setTimeout(() => { document.title = "held"; }, 1000);
  });
  button.addEventListener("mouseup", () => {
    seen.ups += 1;
    clearTimeout(timer);
    // The page's own clock decides, as a real hold-to-confirm does: a timer the runner delivers
    // late must not turn a full-length press into a click.
    seen.dwell = downAt < 0 ? 0 : performance.now() - downAt;
    if (seen.dwell >= 1000) document.title = "held";
    downAt = -1;
  });
  button.addEventListener("click", () => {
    seen.clicks += 1;
    if (document.title !== "held") document.title = "clicked";
  });
  window.__holdReset = () => {
    Object.assign(seen, {downs: 0, ups: 0, clicks: 0, dwell: 0});
    downAt = -1; document.title = "hold";
  };
</script>`;

test(
  "page.hold confirms a button that waits a second on mousedown",
  {
    skip:
      !process.env.REQUIRE_E2E &&
      (!existsSync(chromePath) || !existsSync(extension) || !existsSync(cli)),
  },
  async () => {
    const home = await mkdtemp(join(tmpdir(), "bue-hold-"));
    const env = { ...process.env, BROWSERKIT_HOME: home, SITE_TO_API_HOME: join(home, "s2a") };
    const site = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(page);
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${site.address().port}/`;
    const bridge = spawn(process.execPath, [cli, "serve"], { env, stdio: "ignore" });
    const profile = await mkdtemp(join(tmpdir(), "bue-hold-chrome-"));
    let chrome;
    try {
      await waitFor(async () => JSON.parse(await readFile(join(home, "bridge.json"), "utf8")));
      chrome = spawn(
        chromePath,
        [
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          `--load-extension=${extension}`,
          `--disable-extensions-except=${extension}`,
          "--no-first-run",
          "--no-default-browser-check",
          ...(process.platform === "linux" && process.env.CI ? ["--no-sandbox"] : []),
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      await connectExtension(profile, env);
      const result = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "hold",
          `page = await browser.openTab(${JSON.stringify(url)}, { foreground: true });
           await page.hold('#hold', {ms: 1200});
           const seen = await page.evaluate(() => window.__hold);
           console.log('TITLE ' + (await page.title()) + ' ' + JSON.stringify(seen));
           // A transient overlay covers the button at press time. It clears after 500 ms, inside
           // the engine's re-land window, so the press waits for the button instead of hitting it.
           await page.evaluate(() => {
             const r = document.querySelector('#hold').getBoundingClientRect();
             const ov = document.createElement('div');
             ov.style.cssText = 'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;background:#f00;z-index:99999';
             document.body.append(ov);
             setTimeout(() => ov.remove(), 500);
             window.__holdReset();
           });
           await page.hold('#hold', {ms: 300});
           console.log('OVERLAY ' + JSON.stringify(await page.evaluate(() => window.__hold)));`,
        ],
        { env },
      );
      assert.match(result.stdout, /TITLE held/, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout, /TITLE clicked/, result.stdout + result.stderr);
      // What a hold-to-confirm control itself sees: one press, one release, a second of dwell.
      const seen = JSON.parse(/TITLE \S+ (\{.*\})/.exec(result.stdout)[1]);
      assert.deepEqual(
        [seen.downs, seen.ups, seen.clicks],
        [1, 1, 1],
        result.stdout + result.stderr,
      );
      assert.ok(seen.dwell >= 1000, `the page saw ${seen.dwell} ms of press: ${result.stdout}`);
      // The overlay was over the button when the press landed. A press sent blind would have gone
      // to the overlay, leaving the button with a mouseup and no mousedown or click.
      const overlay = JSON.parse(/OVERLAY (\{.*\})/.exec(result.stdout)?.[1] ?? "null");
      assert.deepEqual(
        overlay && [overlay.downs, overlay.ups, overlay.clicks],
        [1, 1, 1],
        result.stdout + result.stderr,
      );
    } finally {
      chrome?.kill();
      bridge.kill();
      site.close();
      await sleep(200);
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
        () => {},
      );
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
        () => {},
      );
    }
  },
  90000,
);

async function connectExtension(profile, env) {
  const port = await chromePort(profile);
  const worker = await waitFor(async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const found = targets.find((item) => item.url.endsWith("/service-worker.js"));
    if (!found) throw new Error("no worker yet");
    return found;
  }, 60000);
  const reply = await nativeBootstrap(env);
  const cdp = await connect(worker.webSocketDebuggerUrl);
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
  }, 30000);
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
    header.writeUInt32LE(body.length, 0);
    host.stdin.end(Buffer.concat([header, body]));
  });
}

async function waitFor(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      return await check();
    } catch (error) {
      last = error;
      await sleep(100);
    }
  }
  throw last ?? new Error("timed out");
}

function connect(url) {
  const socket = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const opened = new Promise((done) => socket.once("open", done));
  return async (method, params = {}) => {
    await opened;
    const callId = ++id;
    socket.send(JSON.stringify({ id: callId, method, params }));
    return new Promise((done) => waiting.set(callId, done));
  };
}
