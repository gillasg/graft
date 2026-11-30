// End to end: the password-save flow on pages that behave like real sites do (instant, slow,
// refusing, a code step, an app that swaps the screen, remembered accounts), in real Chrome with
// the built extension, a fake `bw` recording what a save sent, and the bridge CLI. The pages are
// local and the passwords are fake: no real site and no real vault are touched.
import test from "node:test";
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
import { fakeVault, NEW, SAVED, vaultRoutes } from "./vault-site.mjs";
import { chromePort } from "./helpers/chrome-port.mjs";

const chromePath =
  process.env.CHROME_PATH ??
  resolve("../.slice0-audit/chrome-for-testing-157.0.8103.78/chrome-win64/chrome.exe");
const extension = resolve("apps/extension/build");
const cli = resolve("apps/bridge/dist/cli.js");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const execRun = promisify(execFile);
// Only a failing run writes here; CI uploads the folder when the job fails.
const outputDir = fileURLToPath(new URL("../test-output/", import.meta.url));
const workerLogs = [];
let workerCdp;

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
  "a password the agent typed is saved only when the site took it",
  {
    skip:
      !process.env.REQUIRE_E2E &&
      (!existsSync(chromePath) || !existsSync(extension) || !existsSync(cli)),
  },
  async (t) => {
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
        const result = await run(
          process.execPath,
          [cli, "repl", "--session", session, "--timeout", "60000", code],
          { env },
        );
        // A password never reaches the output of a run, whatever the page did.
        for (const secret of [NEW.password, SAVED.password, "fake-stale-Passw0rd!"])
          assert.ok(!result.stdout.includes(secret), "a password reached the output");
        return result;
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

      await sub("an instant success is saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/instant")));
        assert.match(stdout, /Account created|Welcome/, stdout);
        assert.doesNotMatch(
          stdout,
          new RegExp(NEW.password.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        );
        assert.deepEqual(await savedLogins(), [
          { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
        ]);
      });

      await sub("a slow success (the form stays about three seconds) is saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/slow")));
        assert.match(stdout, /saved/, stdout);
        await waitFor(async () => {
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        }, 12_000);
      });

      await sub("a refusal (the form stays with an error) is not saved", async () => {
        await vault.reset();
        await cell(fillAndSubmit(url("/vault/refused")));
        await noWrites();
      });

      await sub("a sign-up waiting on its email code saves once the code goes in", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/code-ok")));
        assert.match(stdout, /not saved yet/, stdout);
        await noWrites();
        const done = await cell(`
          await page.getByLabel("Code").fill("123456");
          await page.getByRole("button", { name: "Verify" }).click();
          await page.title()`);
        assert.match(done.stdout, /saved to Agent Accounts/, done.stdout);
        assert.deepEqual(await savedLogins(), [
          { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
        ]);
      });

      // Batch 3 (Stack Overflow, PyPI): both were saved before the account existed.
      await sub("a check-your-email wall is not saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/check-email")));
        assert.match(stdout, /not saved yet/, stdout);
        await noWrites();
      });

      // Batch 4 (Cloudflare, Backloggd): a passed Turnstile and a five-second redirect lost the save.
      await sub("a slow sign-up past a passed Turnstile is saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/slower")));
        assert.match(stdout, /saved to Agent Accounts/, stdout);
        assert.deepEqual(await savedLogins(), [
          { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
        ]);
      });

      // Batch 4 (Discogs): login.X → accounts.X through a blank page, then "check your email".
      await sub("a verify wall drawn after a redirect hop is not saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/hop-signup")));
        assert.match(stdout, /not saved yet/, stdout);
        await noWrites();
      });

      await sub("a captcha left on the page is not saved", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/fastly")));
        assert.doesNotMatch(stdout, /saved to Agent Accounts/, stdout);
        await noWrites();
      });

      await sub("a code step that names a refusal is not saved", async () => {
        await vault.reset();
        await cell(fillAndSubmit(url("/vault/code-refused")));
        await noWrites();
      });

      await sub("a two-step sign-up saves only after its last step", async () => {
        await vault.reset();
        await cell(fillAndSubmit(url("/vault/join")));
        await noWrites();
        const { stdout } = await cell(`
          await page.getByLabel("Username").fill("new-user");
          await page.getByLabel("Full name").fill("New User");
          await page.getByRole("button", { name: "Create Account" }).click();
          await page.title()`);
        assert.match(stdout, /saved/, stdout);
        assert.deepEqual(await savedLogins(), [
          { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
        ]);
      });

      await sub("after bu.newPassword the agent still reads and finishes its sign-up", async () => {
        await vault.reset();
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/signup-terms"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          const made = await bu.newPassword();
          const state = await bu.state();
          const read = await page.read();
          const challenges = await page.challenges();
          const stolen = await page.evaluate(() => document.querySelector("input[type=password]").value).then(() => "read", (e) => String(e.message).split(":")[0]);
          // Graft's own locator reads still run (PyPI: boundingBox on the captcha was refused).
          const terms = page.getByLabel("I agree to the terms");
          const box = await terms.boundingBox();
          const located = { box: Boolean(box && box.width > 0), visible: await terms.isVisible(), count: await page.locator("input[type=password]").count(), frames: Array.isArray(await page.frames().map((f) => f.url)) };
          const typed = await page.locator("input[type=password]").inputValue().then(() => "read", (e) => String(e.message).split(":")[0]);
          await terms.click();
          await page.getByRole("button", { name: "Continue" }).click();
          console.log("SIGNUP " + JSON.stringify({ filled: made.filled, state: state.includes("I agree"), read: String(read.text ?? "").includes("Create account"), challenges: challenges.map((c) => c.provider), stolen, located, typed, title: await page.title() }));`);
        const found = /SIGNUP (.*)/.exec(stdout);
        assert.ok(found, stdout);
        const answer = JSON.parse(found[1]);
        assert.equal(answer.filled, 1, stdout);
        assert.equal(answer.state, true, stdout);
        assert.equal(answer.read, true, stdout);
        assert.deepEqual(answer.challenges, ["hCaptcha"], stdout);
        assert.notEqual(answer.stolen, "read", "agent code never reads the vault password");
        assert.match(answer.stolen, /SECRET_ON_PAGE|CHROME_ERROR/, stdout);
        assert.deepEqual(
          answer.located,
          { box: true, visible: true, count: 1, frames: true },
          stdout,
        );
        assert.match(answer.typed, /SECRET_ON_PAGE|CHROME_ERROR/, "inputValue stays refused");
        assert.equal(answer.title, "Welcome", stdout);
      });

      // Batch 5 (CodePen): the login was saved with an empty username.
      await sub("a username typed after bu.newPassword is saved with the login", async () => {
        await vault.reset();
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/password-first"))}, { newTab: true });
          await page.getByLabel("Your Name").fill("New User");
          await bu.newPassword();
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.getByLabel("Choose a username").fill("graft-new");
          await page.getByRole("button", { name: "Submit" }).click();
          await page.title()`);
        assert.match(stdout, /saved to Agent Accounts/, stdout);
        const [saved] = await savedLogins();
        assert.equal(saved.username, "graft-new", stdout);
      });

      // Batch 5 (Chess.com): a hidden random username suggestion was saved instead of the email.
      await sub("a hidden username suggestion is not saved as the login", async () => {
        await vault.reset();
        const { stdout } = await cell(fillAndSubmit(url("/vault/hidden-suggestion")));
        assert.match(stdout, /saved to Agent Accounts/, stdout);
        assert.deepEqual(await savedLogins(), [
          { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
        ]);
      });

      await sub("a button that does not say submit still saves", async () => {
        await vault.reset();
        const { stdout } = await cell(
          fillAndSubmit(
            url("/vault/button"),
            "await page.getByRole('button', { name: \"Let's go\" }).click()",
          ),
        );
        assert.match(stdout, /Account created/, stdout);
        assert.equal((await writes()).length, 1);
        assert.equal((await savedLogins())[0].password, NEW.password);
      });

      await sub("a pointer click on a plain button saves", async () => {
        await vault.reset();
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/pointer"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").fill(${JSON.stringify(NEW.password)});
          const box = await page.locator("#go").boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.title()`);
        assert.match(stdout, /Account created/, stdout);
        assert.equal((await writes()).length, 1);
        assert.equal((await savedLogins())[0].password, NEW.password);
      });

      await sub("Enter on the password field saves", async () => {
        await vault.reset();
        const { stdout } = await cell(
          fillAndSubmit(url("/vault/enter"), "await page.keyboard.press('Enter')"),
        );
        assert.match(stdout, /Account created/, stdout);
        assert.equal((await writes()).length, 1, stdout);
        assert.equal((await savedLogins())[0].password, NEW.password);
      });

      await sub("an app that removes the field without navigating saves", async () => {
        await vault.reset();
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/spa"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").pressSequentially(${JSON.stringify(NEW.password)});
          await page.getByRole("button", { name: "Continue" }).click();
          await page.title()`);
        assert.match(stdout, /Account created/, stdout);
        assert.equal((await writes()).length, 1, stdout);
        assert.equal((await savedLogins())[0].password, NEW.password);
      });

      await sub("a new password with a confirmation is saved once", async () => {
        await vault.reset();
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/confirm"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").fill(${JSON.stringify(NEW.password)});
          await page.locator("[name=confirm_password]").fill(${JSON.stringify(NEW.password)});
          await page.getByRole("button", { name: "Continue" }).click();
          await page.title()`);
        assert.match(stdout, /Account created/, stdout);
        assert.equal((await writes()).length, 1, JSON.stringify(await writes()));
        assert.equal((await savedLogins())[0].password, NEW.password);
      });

      await sub("bu.signIn passes an account chooser and signs in", async () => {
        await vault.reset([vault.login(SAVED.username, SAVED.password, url("/vault/chooser"))]);
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/chooser"))}, { newTab: true });
          const signed = await bu.signIn({ account: ${JSON.stringify(SAVED.username)} });
          console.log("SIGNIN " + JSON.stringify(signed));
          await page.title()`);
        const signed = result(stdout, "SIGNIN");
        assert.equal(signed.signedIn, true, stdout);
        assert.equal(signed.account, SAVED.username, stdout);
        assert.match(stdout, /Signed in/, stdout);
      });

      await sub("a refused saved login is named stale, not retried blind", async () => {
        await vault.reset([
          vault.login(SAVED.username, "fake-stale-Passw0rd!", url("/vault/chooser")),
        ]);
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/chooser/rejected"))}, { newTab: true });
          const signed = await bu.signIn({ account: ${JSON.stringify(SAVED.username)} });
          console.log("SIGNIN " + JSON.stringify(signed))`);
        const signed = result(stdout, "SIGNIN");
        assert.equal(signed.signedIn, false, stdout);
        assert.equal(signed.reason, "SAVED_LOGIN_REJECTED", stdout);
      });

      await sub("a locked manager offers the unlock hand-off, and Done saves it", async () => {
        await vault.reset();
        await vault.lock();
        // An earlier instant-success tab can still be open (CI's slower run keeps it just under
        // the idle-tab cleanup); only the tab this cell opens carries the new hand-off.
        const before = await handoffTargets(profile, url("/vault/instant"));
        const pending = cell(fillAndSubmit(url("/vault/instant")), "vault-locked");
        await answerHandoff(profile, url("/vault/instant"), () => vault.unlock(), before);
        const { stdout } = await pending;
        assert.match(stdout, /unlocked it and the login was saved/, stdout);
        await waitFor(async () => {
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        }, 12_000);
      });

      await sub("plain clicks still open target=_blank and window.open tabs", async () => {
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/popups"))}, { newTab: true });
          const before = new Set((await browser.tabs()).map((tab) => tab.id));
          await page.locator("#blank").click();
          await new Promise((done) => setTimeout(done, 1200));
          await page.locator("#win").click();
          await new Promise((done) => setTimeout(done, 1200));
          const fresh = (await browser.tabs()).filter((tab) => !before.has(tab.id)).map((tab) => tab.url);
          console.log("POPUPS " + JSON.stringify(fresh))`);
        const fresh = result(stdout, "POPUPS");
        assert.ok(
          fresh.some((tab) => tab.endsWith("/vault/popup-one")),
          stdout,
        );
        assert.ok(
          fresh.some((tab) => tab.endsWith("/vault/popup-two")),
          stdout,
        );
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

/** The page targets already showing `target`, so the hand-off watcher only takes a new one. */
async function handoffTargets(profile, target) {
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
async function answerHandoff(profile, target, beforeDone, known = new Set()) {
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
  const result = await cdpCall(cdp, "Runtime.evaluate", {
    expression: PROBE,
    returnByValue: true,
  }).catch((failure) => ({ error: { message: String(failure?.message ?? failure) } }));
  return result?.result?.result?.value ?? result?.error ?? { probe: "failed" };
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
