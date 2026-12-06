// Shared harness for the bridge end-to-end suites: the built extension in real Chrome, the
// bridge, the CLI and the MCP server, plus the fixture site they drive. Each suite file boots
// its own browser and bridge so its subtests can run in a separate CI shard; the fixture site,
// Chrome start-up and teardown stay in one place.
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import WebSocket from "ws";
import { dataRoutes } from "./../data-site.mjs";
import { fakeLoginVault, loginRoutes } from "./../login-site.mjs";
import { chromePort } from "./chrome-port.mjs";

export const chromePath =
  process.env.CHROME_PATH ??
  resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe");
export const extension = resolve("apps/extension/build");
export const cli = resolve("apps/bridge/dist/cli.js");
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const execRun = promisify(execFile);
// Keep stderr in a failed run's message: CI otherwise shows only "code 1".
export const run = async (...args) => {
  try {
    return await execRun(...args);
  } catch (error) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join("\n");
    if (detail) error.message = `${error.message}\n${detail}`;
    throw error;
  }
};
// A 1x1 PNG.
export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

function available() {
  return (
    Boolean(process.env.REQUIRE_E2E) ||
    (existsSync(chromePath) && existsSync(extension) && existsSync(cli))
  );
}

// Boots one browser, bridge and fixture site, then runs `body(t, ctx)` inside the outer test so
// every subtest shares them. Teardown always runs, even when a subtest throws.
export function bridgeSuite(title, body) {
  test(title, { skip: !available() }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "bue-home-"));
    const vault = await fakeLoginVault(home, "127.0.0.1");
    const env = {
      ...process.env,
      ...vault.env,
      BROWSER_USE_EXTENSION_HOME: home,
      SITE_TO_API_HOME: join(home, "site-to-api"),
    };
    const site = createServer((request, response) => {
      if (request.url?.startsWith("/catalog")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Catalog</title><h1>Catalog</h1><input id="q" placeholder="Search">
          <ul><li>Alpha</li><li>Beta</li><li>Gamma</li></ul>
          <button onclick="document.getElementById('out').textContent='added'">Add</button><p id="out"></p>
          <table><tr><th>Model</th><th>Price</th></tr><tr><td>iPhone 16</td><td>69,900</td></tr><tr><td>iPhone 16 Plus</td><td>79,900</td></tr></table>
          <a href="/catalog?page=2">Next page</a>`,
        );
        return;
      }
      if (request.url?.startsWith("/form")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Signup</title>
          <div id="consent" style="position:fixed;bottom:0;left:0;right:0;height:120px;background:#eee">We use cookies to improve your experience.
          <button onclick="document.getElementById('consent').remove();document.title+=' rejected'">Reject all</button>
          <button onclick="document.getElementById('consent').remove();document.title+=' accepted'">Accept all</button></div>
          <form onsubmit="event.preventDefault();var f=this;setTimeout(function(){document.getElementById('done').textContent='Thanks, '+f.email.value+' from '+f.country.value+(f.terms.checked?' (agreed)':'')+' '+document.querySelector('[aria-label=Notes]').innerText},300)">
          <label>Email <input name="email" type="email" required></label>
          <label for="country">Country</label><select id="country" name="country"><option value="">Choose</option><option value="in">India</option><option value="fr">France</option></select>
          <fieldset><legend>Plan</legend><label><input type="radio" name="plan" value="free" checked> Free</label><label><input type="radio" name="plan" value="pro"> Pro</label></fieldset>
          <label><input type="checkbox" name="terms" style="display:none"> I agree to the terms</label>
          <input type="range" aria-label="Seats" min="1" max="10" step="1" value="3">
          <div contenteditable="true" aria-label="Notes" style="min-height:20px;border:1px solid"></div>
          <div contenteditable="true" aria-label="Message" style="min-height:20px;border:1px solid" onbeforeinput="event.preventDefault()" onpaste="event.preventDefault();this.textContent=event.clipboardData.getData('text/plain')"></div>
          <button>Continue</button></form><p id="done"></p>
          <video width="160" height="90" muted></video>`,
        );
        return;
      }
      if (request.url?.startsWith("/challenge")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Just a moment...</title><div id="challenge-stage">Verify you are human</div>`,
        );
        return;
      }
      if (request.url?.startsWith("/collapsed")) {
        // A narrow-layout search box folded behind a toggle, like Wikipedia in Split View.
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Collapsed</title><header><button class="search-toggle" aria-label="Search"
          onclick="document.getElementById('box').hidden=false">S</button>
          <div id="box" hidden><input name="search" placeholder="Search"></div></header>`,
        );
        return;
      }
      if (request.url?.startsWith("/media/photo.png")) {
        response.setHeader("content-type", "image/png");
        response.end(Buffer.from(PNG, "base64"));
        return;
      }
      if (request.url?.startsWith("/media")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Media</title><img id="photo" src="/media/photo.png">
          <div id="drop" style="border:1px dashed">Drop photos here<input type="file" accept="image/*" multiple style="display:none"></div>`,
        );
        return;
      }
      if (request.url?.startsWith("/api/origin")) {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            referer: request.headers.referer ?? null,
            origin: request.headers.origin ?? null,
          }),
        );
        return;
      }
      if (request.url?.startsWith("/api/echo")) {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              method: request.method,
              body,
              csrf: request.headers["x-csrf-token"] ?? null,
            }),
          );
        });
        return;
      }
      if (request.url?.startsWith("/slow")) {
        setTimeout(() => {
          response.setHeader("content-type", "text/html");
          response.end("<title>Slow</title>slow");
        }, 3000);
        return;
      }
      if (request.url?.startsWith("/media/stream.m3u8")) {
        response.setHeader("content-type", "application/vnd.apple.mpegurl");
        response.end("#EXTM3U\n#EXT-X-VERSION:3\n");
        return;
      }
      if (request.url?.startsWith("/hls")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>HLS</title><video id="v" muted></video>
          <script>fetch("/media/stream.m3u8").catch(() => {}); window.publicFunction = (a, b) => a + b;</script>`,
        );
        return;
      }
      if (request.url?.startsWith("/provider")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Provider</title>
          <div class="ql-editor" contenteditable="true" style="min-height:24px"></div>
          <button aria-label="Send message" onclick="const editor = document.querySelector('.ql-editor');
            const sent = editor.innerText.trim(); editor.innerText = '';
            setTimeout(() => { const reply = document.createElement('model-response');
              reply.innerHTML = '<message-content></message-content>'; reply.firstChild.textContent = 'answer: ' + sent;
              document.body.append(reply); }, 200)">Send</button>`,
        );
        return;
      }
      if (request.url?.startsWith("/api/language")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ language: request.headers["accept-language"] }));
        return;
      }
      if (request.url?.startsWith("/api/forbidden")) {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "forbidden" }));
        return;
      }
      if (request.url?.startsWith("/api/items")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ items: ["a", "b", "c"] }));
        return;
      }
      if (request.url?.startsWith("/popunder")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Popunder</title><button onclick="window.open('/catalog?popup', '_blank')">open</button>`,
        );
        return;
      }
      if (request.url?.startsWith("/ticker")) {
        // A page that keeps working without media: a trace of it always has events to report.
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Ticker</title><div id="tick"></div>
          <script>setInterval(() => { document.getElementById("tick").textContent = String(Date.now()); }, 25);</script>`,
        );
        return;
      }
      if (request.url?.startsWith("/autoplay")) {
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>Autoplay</title><video id="v" autoplay loop></video><audio id="a" autoplay loop></audio>
          <script>for (const m of document.querySelectorAll('video,audio')) m.play().catch(() => {});</script>`,
        );
        return;
      }
      if (request.url?.startsWith("/job")) {
        const number = new URL(request.url, "http://localhost").searchParams.get("i") ?? "0";
        setTimeout(() => {
          response.setHeader("content-type", "text/html");
          response.end(`<title>Job ${number}</title><h1>Job ${number}</h1><p>done</p>`);
        }, 250);
        return;
      }
      if (dataRoutes(request, response)) return;
      if (loginRoutes(request, response)) return;
      response.setHeader("content-type", "text/html");
      response.end(
        `<title>Shop</title><h1>Shop</h1><button onclick="document.title='bought'">Buy</button>`,
      );
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const siteUrl = `http://127.0.0.1:${site.address().port}/`;
    const bridge = spawn(process.execPath, [cli, "serve"], { env, stdio: "ignore" });
    const profile = await mkdtemp(join(tmpdir(), "bue-chrome-"));
    let chrome;
    try {
      const state = await waitFor(async () =>
        JSON.parse(await readFile(join(home, "bridge.json"), "utf8")),
      );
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
          // Linux CI runners forbid the user namespaces Chrome's sandbox needs.
          ...(process.platform === "linux" && process.env.CI ? ["--no-sandbox"] : []),
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      const worker = await connectExtension(profile, env);

      await body(t, { env, home, siteUrl, worker, state, chrome, profile, bridge });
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
  });
}

// Chrome only finds native hosts registered for the real browser, so the test answers the
// extension's bootstrap itself with what the native host returns.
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
  // Wake the connection: the extension retries on tab activation.
  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  const browser = await connect(version.webSocketDebuggerUrl);
  await browser("Target.createTarget", { url: "about:blank" });
  await waitFor(async () => {
    const { stdout } = await run(process.execPath, [cli, "status"], { env });
    if (!/1 browser/.test(stdout)) throw new Error(stdout);
  }, 30000);
  return cdp;
}

export function nativeBootstrap(env, message) {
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
      JSON.stringify(
        message ?? {
          kind: "native.bootstrap",
          protocolVersion: { major: 1, minor: 6 },
          clientInstanceId: "091b9308-1ee9-420e-b71f-a564a5a27701",
          browserRunId: "3ee7ba6e-5aad-4692-9e4e-fb4cff0964f8",
        },
      ),
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    host.stdin.end(Buffer.concat([header, body]));
  });
}

export function mcpClient(env) {
  const child = spawn(process.execPath, [cli, "mcp"], { env });
  let buffer = "";
  let id = 0;
  const waiting = new Map();
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    }
  });
  return {
    call: (method, params) =>
      new Promise((done, fail) => {
        const my = ++id;
        waiting.set(my, (message) =>
          message.error ? fail(new Error(message.error.message)) : done(message.result),
        );
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      }),
    close: () => child.kill(),
  };
}

export async function waitFor(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      return await check();
    } catch (error) {
      last = error;
      await sleep(150);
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
    return new Promise((done) => {
      waiting.set(++id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
}
