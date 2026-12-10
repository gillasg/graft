// Live isolated contexts on a real Chrome for Testing: browser.isolatedContexts.create runs
// its Target.createBrowserContext / createTarget / disposeBrowserContext over the bridge's
// true browser-level CDP WebSocket session (Chrome refuses those calls on extension tab
// sessions), load adds cookies to the context only, and the main profile's jar is untouched.
// Zero mocks: real Chrome, real extension, real browser socket end to end.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromePort } from "./helpers/chrome-port.mjs";
import { connect, waitFor } from "./helpers/bridge-chrome.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const chromePath =
  process.env.CHROME_PATH ??
  (process.platform === "linux"
    ? join(
        process.env.HOME ?? "",
        ".cache/chrome-for-testing/linux-157.0.8103.78/chrome-linux64/chrome",
      )
    : resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe"));
const extension = resolve("apps/extension/build");
const cli = resolve("apps/bridge/dist/cli.js");

test(
  "isolatedContexts.create/load/dispose over a browser-level session, main jar untouched",
  {
    skip:
      !process.env.REQUIRE_E2E &&
      (!existsSync(chromePath) || !existsSync(extension) || !existsSync(cli)),
  },
  async () => {
    const home = await mkdtemp(join(tmpdir(), "bue-iso-"));
    const profile = await mkdtemp(join(tmpdir(), "bue-iso-chrome-"));
    const site = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end("<title>iso page</title><h1>iso</h1>");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const siteUrl = `http://127.0.0.1:${site.address().port}/`;

    // Chrome first: the bridge needs the browser endpoint URL in its environment, and that
    // URL only exists once Chrome's debugging port is known.
    const chrome = spawn(chromePath, [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--headless=new",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ]);
    let bridge;
    let browserWs;
    try {
      const port = await chromePort(profile);
      const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
      const browserWsUrl = version.webSocketDebuggerUrl;
      assert.ok(browserWsUrl, "Chrome advertises a browser WebSocket endpoint");
      const env = {
        ...process.env,
        BROWSERKIT_HOME: home,
        SITE_TO_API_HOME: join(home, "s2a"),
        BROWSERKIT_BROWSER_WS_URL: browserWsUrl,
      };
      bridge = spawn(process.execPath, [cli, "serve"], { env, stdio: "ignore" });
      await waitFor(async () => JSON.parse(await readFile(join(home, "bridge.json"), "utf8")));
      await connectExtension(profile, env);
      browserWs = connect(browserWsUrl);

      const repl = async (code) => {
        try {
          const result = await run(
            process.execPath,
            [cli, "repl", "--session", "iso-e2e", "--timeout", "120000", code],
            { env, maxBuffer: 16 * 1024 * 1024 },
          );
          return result.stdout;
        } catch (error) {
          return `${error.stdout ?? ""}\n${error.stderr ?? ""}\n${error.message ?? ""}`;
        }
      };
      const logged = (out, label) => {
        const match = new RegExp(`^${label} (\\{.*\\})$`, "m").exec(out);
        assert.ok(match, `${label} line in output:\n${out}`);
        return JSON.parse(match[1]);
      };

      // create: browser context + target inside it + jar cookies + navigation, all live.
      const createdOut = await repl(`
        let created; let failed;
        try {
          created = await browser.isolatedContexts.create({
            name: "iso1",
            openUrl: ${JSON.stringify(siteUrl)},
            cookies: [{name: "iso_cookie", value: "inside", domain: "127.0.0.1", path: "/", secure: false}],
          });
        } catch (e) { failed = String(e && e.message || e); }
        console.log("ISO_CREATE " + JSON.stringify(created || { error: failed }));
      `);
      const created = logged(createdOut, "ISO_CREATE");
      assert.equal(created.error, undefined, JSON.stringify(created));
      assert.equal(created.context, "iso1");
      assert.equal(created.cookiesLoaded, 1);
      assert.equal(created.url, siteUrl);
      assert.ok(created.browserContextId, "a real browser context id came back");

      // load: a second cookie joins the same context.
      const loadedOut = await repl(`
        let loaded; let failed;
        try {
          loaded = await browser.isolatedContexts.load("iso1", {
            cookies: [{name: "iso_second", value: "two", domain: "127.0.0.1", path: "/", secure: false}],
          });
        } catch (e) { failed = String(e && e.message || e); }
        console.log("ISO_LOAD " + JSON.stringify(loaded || { error: failed }));
      `);
      assert.equal(logged(loadedOut, "ISO_LOAD").loaded, 1);

      // The cookies live in the isolated context only: read back over flat sessions on the
      // browser socket -- present on the context's own target, absent from a main-profile
      // target (the anchor tab), whose jar is the profile's real one.
      const cookiesOn = async (targetId) => {
        const attached = await browserWs("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        assert.ok(attached.result?.sessionId, JSON.stringify(attached));
        const reply = await browserWs(
          "Network.getCookies",
          { urls: [siteUrl] },
          attached.result.sessionId,
        );
        await browserWs("Target.detachFromTarget", { sessionId: attached.result.sessionId }).catch(
          () => {},
        );
        return (reply.result?.cookies ?? []).map((cookie) => cookie.name);
      };
      const contextNames = await cookiesOn(created.targetId);
      assert.ok(contextNames.includes("iso_cookie"), contextNames.join(","));
      assert.ok(contextNames.includes("iso_second"), contextNames.join(","));
      const targets = await browserWs("Target.getTargets");
      const mainTarget = (targets.result?.targetInfos ?? []).find(
        (t) => t.type === "page" && t.browserContextId !== created.browserContextId,
      );
      assert.ok(mainTarget, "a main-profile target exists to compare against");
      const mainNames = await cookiesOn(mainTarget.targetId);
      assert.ok(!mainNames.includes("iso_cookie"), `main jar untouched: ${mainNames}`);
      assert.ok(!mainNames.includes("iso_second"), `main jar untouched: ${mainNames}`);

      // dispose: tab closes, context is discarded, nothing remains registered.
      const disposedOut = await repl(`
        let disposed; let failed;
        try { disposed = await browser.isolatedContexts.dispose("iso1"); }
        catch (e) { failed = String(e && e.message || e); }
        console.log("ISO_DISPOSE " + JSON.stringify(disposed || { error: failed }));
        console.log("ISO_LIST " + JSON.stringify(await browser.isolatedContexts.list()));
      `);
      assert.deepEqual(logged(disposedOut, "ISO_DISPOSE"), {
        disposed: true,
        context: "iso1",
        browserContextId: created.browserContextId,
      });
      assert.deepEqual(logged(disposedOut, "ISO_LIST"), { contexts: [] });

      // The disposed context's target is gone: it can no longer be attached to at all.
      const after = await browserWs("Target.attachToTarget", {
        targetId: created.targetId,
        flatten: true,
      });
      assert.ok(after.error, "the discarded context's target no longer exists");
    } finally {
      browserWs?.close();
      chrome.kill();
      bridge?.kill();
      site.close();
      await sleep(300);
      for (const dir of [profile, home])
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
          () => {},
        );
    }
  },
);

/** Wires the freshly launched extension to the bridge, as helpers/bridge-chrome.mjs does. */
async function connectExtension(profile, env) {
  const port = await chromePort(profile);
  const worker = await waitFor(async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const found = targets.find((item) => item.url.endsWith("/service-worker.js"));
    if (!found) throw new Error("no worker yet");
    return found;
  }, 60000);
  const reply = await nativeBootstrap(env);
  const workerCdp = connect(worker.webSocketDebuggerUrl);
  await waitFor(async () => {
    const ready = await workerCdp("Runtime.evaluate", {
      expression: "typeof chrome?.runtime?.id",
      returnByValue: true,
    });
    if (ready.result?.result?.value !== "string") throw new Error("worker not ready");
  });
  await workerCdp("Runtime.evaluate", {
    expression: `chrome.runtime.sendNativeMessage = (_host, request, callback) => callback(${JSON.stringify(reply)});`,
  });
  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  const browser = connect(version.webSocketDebuggerUrl);
  await browser("Target.createTarget", { url: "about:blank" });
  browser.close();
  await waitFor(async () => {
    const { stdout } = await run(process.execPath, [cli, "status"], { env });
    if (!/1 browser/.test(stdout)) throw new Error(stdout);
  }, 30000);
  workerCdp.close();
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
