// End to end: bu.signIn() on forms where real sites put them (an open shadow root, a same-origin
// iframe, a frame of another origin on the same site), refusing a frame of another site, a form
// that does not react, and the page handle staying usable after a failed sign-in. Real Chrome,
// the built extension, a fake `bw` and the bridge CLI; local pages and fake passwords only.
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
import { AgentInbox, secretStoreFor } from "../packages/credentials/dist/index.js";
import { mailMessage, startMailServer } from "../packages/credentials/test/mail-server.mjs";
import { SIGNIN, checkClicks, fakeVaultFor, signinRoutes } from "./signin-site.mjs";
import { chromePort } from "./helpers/chrome-port.mjs";

const chromePath =
  process.env.CHROME_PATH ??
  resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe");
const extension = resolve("apps/extension/build");
const cli = resolve("apps/bridge/dist/cli.js");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const execRun = promisify(execFile);

const run = async (...args) => {
  try {
    return await execRun(...args);
  } catch (error) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join("\n");
    if (detail) error.message = `${error.message}\n${detail}`;
    throw error;
  }
};

const result = (stdout, marker) => {
  const found = new RegExp(marker + " (.*)").exec(stdout);
  assert.ok(found, stdout);
  return JSON.parse(found[1]);
};

test(
  "bu.signIn finds forms in shadow roots and frames and keeps the page handle",
  {
    skip:
      !process.env.REQUIRE_E2E &&
      (!existsSync(chromePath) || !existsSync(extension) || !existsSync(cli)),
  },
  async (t) => {
    const seen = [];
    const site = createServer((request, response) => {
      if (signinRoutes(seen)(request, response)) return;
      response.setHeader("content-type", "text/html");
      response.end("<title>Fixture</title><p>fixture</p>");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const port = site.address().port;
    const home = await mkdtemp(join(tmpdir(), "signin-home-"));
    const vault = await fakeVaultFor(home, ["127.0.0.1", "www.app.localhost"]);
    const env = {
      ...process.env,
      ...vault.env,
      BROWSER_USE_EXTENSION_HOME: home,
      SITE_TO_API_HOME: join(home, "site-to-api"),
    };
    const bridge = spawn(process.execPath, [cli, "serve"], { env, stdio: "ignore" });
    const profile = await mkdtemp(join(tmpdir(), "signin-chrome-"));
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
      const signIn = async (url, after = "", before = "") => {
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "signin",
            "--timeout",
            "60000",
            `page = await browser.openTab(${JSON.stringify(url)}, { newTab: true });
            await page.waitForTimeout(500);
            ${before}
            const result = await bu.signIn();
            console.log("SIGNIN " + JSON.stringify(result));
            ${after}
            console.log("RESULT " + JSON.stringify({ result, title: await page.title(), extra: typeof extra === "undefined" ? null : extra }))`,
          ],
          { env },
        );
        assert.ok(!stdout.includes(SIGNIN.password), "the password never reaches agent output");
        return result(stdout, "RESULT");
      };
      const at = (path, host = "127.0.0.1") => `http://${host}:${port}${path}`;

      await t.test("a form in an open shadow root signs in", async () => {
        seen.length = 0;
        const { result: answer, title } = await signIn(at("/signin/shadow"));
        assert.equal(answer.signedIn, true, JSON.stringify(answer));
        assert.equal(title, "Account");
        assert.deepEqual(seen, [
          { host: "127.0.0.1", email: SIGNIN.username, password: SIGNIN.password },
        ]);
      });

      await t.test("a form in a same-origin iframe signs in", async () => {
        seen.length = 0;
        const { result: answer } = await signIn(at("/signin/iframe"));
        assert.equal(answer.signedIn, true, JSON.stringify(answer));
        assert.equal(seen.length, 1);
        assert.equal(seen[0].password, SIGNIN.password);
      });

      await t.test("a form in a cross-origin frame of the same site signs in", async () => {
        seen.length = 0;
        const { result: answer } = await signIn(at("/signin/auth-frame", "www.app.localhost"));
        assert.equal(answer.signedIn, true, JSON.stringify(answer));
        assert.deepEqual(seen, [
          { host: "auth.app.localhost", email: SIGNIN.username, password: SIGNIN.password },
        ]);
      });

      await t.test("a form in another site's frame gets nothing", async () => {
        seen.length = 0;
        const { result: answer } = await signIn(at("/signin/other-site-frame"));
        assert.equal(answer.signedIn, false);
        assert.equal(answer.reason, "FOREIGN_FORM", JSON.stringify(answer));
        assert.deepEqual(seen, []);
      });

      await t.test(
        "a form that does not react is SUBMIT_NO_EFFECT and keeps the email",
        async () => {
          const { result: answer, extra } = await signIn(
            at("/signin/dead"),
            `var extra = await page.evaluate(() => document.querySelector("input[type=email]").value);`,
          );
          assert.equal(answer.reason, "SUBMIT_NO_EFFECT", JSON.stringify(answer));
          assert.match(answer.detail, /didn't react/);
          assert.equal(extra, SIGNIN.username);
        },
      );

      await t.test("a form a captcha holds back is CAPTCHA, not SUBMIT_NO_EFFECT", async () => {
        const { result: answer } = await signIn(at("/signin/captcha"));
        assert.equal(answer.signedIn, false);
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.match(answer.detail, /Turnstile/);
      });

      await t.test(
        "a one-touch check holding the form gets one click, and the sign-in goes through",
        async () => {
          checkClicks.count = 0;
          const { result: answer } = await signIn(at("/signin/turnstile"));
          assert.equal(answer.signedIn, true, JSON.stringify(answer));
          assert.equal(answer.check, "passed");
          assert.equal(checkClicks.count, 1);
        },
      );

      await t.test("a check that stays is clicked once, then CAPTCHA says hand off", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/turnstile-stuck"));
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.equal(answer.check, "waiting");
        assert.match(answer.detail, /already clicked it once/);
        assert.equal(checkClicks.count, 1, "never a second click");
      });

      // Batch 4 (AniList): CAPTCHA twice with no click, because the "Login" div was never clicked.
      await t.test("a div Login beside a passed Turnstile signs in, not CAPTCHA", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/div-submit"));
        assert.equal(answer.signedIn, true, JSON.stringify(answer));
        assert.equal(checkClicks.count, 0, "a passed check is not clicked");
      });

      // Chess.com 1ecaa5ce: a wrong password came back as signedIn: true.
      await t.test("a page that says the password is incorrect is never signedIn", async () => {
        seen.length = 0;
        const { result: answer } = await signIn(at("/signin/refuses"));
        assert.equal(answer.signedIn, false, JSON.stringify(answer));
        assert.equal(answer.reason, "SAVED_LOGIN_REJECTED", JSON.stringify(answer));
        assert.match(answer.detail, /password is incorrect/);
        assert.equal(seen.length, 1, "the login was submitted once");
      });

      await t.test("a puzzle on the page is never clicked", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/puzzle"));
        assert.equal(answer.signedIn, false);
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.equal(checkClicks.count, 0);
      });

      await t.test("the page handle stays bound after a failed sign-in", async () => {
        for (const path of ["/signin/plain", "/signin/dead"]) {
          const { result: answer, extra } = await signIn(
            at(path),
            `var extra = await page.evaluate(() => location.pathname);`,
          );
          assert.equal(answer.signedIn, false, JSON.stringify(answer));
          assert.equal(extra, path);
        }
      });

      await t.test(
        "a site saved as phone-only hands off at once; nothing is typed or sent",
        async () => {
          seen.length = 0;
          const { result: answer, extra } = await signIn(
            at("/signin/shadow"),
            `var extra = await bu.saveAccount({method: "password", account: ${JSON.stringify(SIGNIN.username)}});`,
            `var saved = await bu.saveAccount({method: "phone-only", account: ${JSON.stringify(SIGNIN.username)}});
            if (!saved.saved) throw new Error("not saved " + JSON.stringify(saved));`,
          );
          assert.equal(answer.signedIn, false);
          assert.equal(answer.reason, "PHONE_ONLY", JSON.stringify(answer));
          assert.equal(answer.method, "phone-only");
          assert.deepEqual(seen, [], "no login reached the site");
          assert.equal(extra.method, "password", "the method can be changed back");
        },
      );

      await t.test(
        "an email-code sign-in finished with bu.fillCode is saved as an Agent Account",
        async () => {
          const mail = await startMailServer();
          process.env.GRAFT_KEYCHAIN_HELPER = vault.env.GRAFT_KEYCHAIN_HELPER;
          const inbox = new AgentInbox(home, secretStoreFor(home), { pollMs: 100 });
          await inbox.connect({
            address: "agent@example.org",
            password: "app-pass",
            preset: "custom",
            imap: { host: "127.0.0.1", port: mail.imapPort, security: "plain" },
            smtp: { host: "127.0.0.1", port: mail.smtpPort, security: "plain" },
            tier: "otp_verification",
          });
          const email = "otp-user@example.org";
          seen.length = 0;
          try {
            const deliver = sleep(4_000).then(() =>
              mail.add(
                mailMessage({
                  from: "Login <noreply@app.localhost>",
                  subject: "Your login code",
                  text: "Your one-time code is 739214.",
                }),
              ),
            );
            const { stdout } = await run(
              process.execPath,
              [
                cli,
                "repl",
                "--session",
                "signin",
                "--timeout",
                "90000",
                `page = await browser.openTab(${JSON.stringify(at("/signin/otp", "www.app.localhost"))}, { newTab: true });
                await page.getByLabel("Email").fill(${JSON.stringify(email)});
                await page.getByRole("button", { name: "Continue" }).click();
                await page.waitForURL(/otp-code/);
                const filled = await bu.fillCode({ waitMs: 60000 });
                console.log("FILLED " + JSON.stringify(filled));`,
              ],
              { env },
            );
            await deliver;
            const filled = result(stdout, "FILLED");
            assert.equal(filled.filled, true, JSON.stringify(filled));
            assert.equal(filled.saved, "saved", JSON.stringify(filled));
            assert.ok(seen.length === 0, "no password went anywhere");
            assert.ok(!stdout.includes("739214"), "the code never reaches agent output");
            const index = JSON.parse(await readFile(join(home, "agent-vault.json"), "utf8"));
            const entry = index.entries.find((item) => item.username === email);
            assert.ok(entry, JSON.stringify(index.entries));
            assert.equal(entry.authMethod, "email-otp");
            assert.equal(entry.host, "app.localhost");
          } finally {
            await mail.close();
          }
        },
      );
    } finally {
      chrome?.kill();
      bridge.kill();
      site.close();
      await sleep(300);
      for (const dir of [profile, home, vault])
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
          () => {},
        );
    }
  },
);

async function waitFor(check, timeout = 15_000) {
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
