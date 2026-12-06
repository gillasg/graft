// Staging for Graft launch videos. Starts a fictional local site and a separate Chrome for
// Testing with Graft's built extension, then hands Playwright a CDP connection so a drive script
// can freeze real Graft pages into beats/. Nothing here touches the user's Chrome, the live
// `graft-chrome` service, or the `recording` profile.
//
// The staging Chrome is a real product window (same extension, same side panel, same cursor). It
// is only launched with a debugging port so a drive script can read it; the raw proof take uses
// `graft record` on a clean profile instead.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = NodePath.resolve(NodePath.dirname(fileURLToPath(import.meta.url)), "../../../..");
export const EXTENSION_ID = "npcdopokfkpfmepknhoecppgdgmkmihh";
export const DEFAULT_DISPLAY = process.env.LAUNCH_VIDEO_DISPLAY ?? ":121";
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The checkout's Chrome for Testing, or CHROME/CHROME_PATH. */
export function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = NodePath.join(NodeOS.homedir(), ".cache/chrome-for-testing");
  const candidates = NodeFS.existsSync(cache)
    ? NodeFS.readdirSync(cache)
        .sort()
        .reverse()
        .map((dir) =>
          NodePath.join(cache, dir, "chrome-linux64", "chrome"),
        )
    : [];
  const found = candidates.find(NodeFS.existsSync);
  if (!found) throw new Error("No Chrome for Testing. Set CHROME=/path/to/chrome.");
  return found;
}

/** A deterministic local site. `routes` maps a pathname to `{type, body}`. */
export async function fixture(routes) {
  const server = NodeHttp.createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const route = routes[path] ?? routes["/"];
    if (!route) return void response.writeHead(404).end("not found");
    response.writeHead(200, { "content-type": route.type ?? "text/html; charset=utf-8" });
    response.end(route.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Fresh profile + native-host manifest for one staging run. Never the user's Chrome profile. */
export async function prepareStaging(out) {
  const root = NodePath.join(out, "stage");
  const profile = NodePath.join(root, "chrome");
  const home = NodePath.join(root, "home");
  await NodeFS.promises.mkdir(NodePath.join(profile, "Default"), { recursive: true });
  await NodeFS.promises.mkdir(NodePath.join(profile, "NativeMessagingHosts"), { recursive: true });
  await NodeFS.promises.mkdir(home, { recursive: true });
  installNativeHost(profile);
  return { root, profile, home };
}

function installNativeHost(profile) {
  const home = NodeOS.homedir();
  const candidates = [
    NodePath.join(home, ".config/google-chrome/NativeMessagingHosts/com.graft.native_host.json"),
    NodePath.join(home, ".config/google-chrome-for-testing/NativeMessagingHosts/com.graft.native_host.json"),
    NodePath.join(home, ".config/chromium/NativeMessagingHosts/com.graft.native_host.json"),
    NodePath.join(home, "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.graft.native_host.json"),
  ];
  const found = candidates.find(NodeFS.existsSync);
  if (!found)
    throw new Error(
      "Graft's native messaging host is not installed. Run `node apps/native-host/scripts/install.mjs` first.",
    );
  NodeFS.copyFileSync(found, NodePath.join(profile, "NativeMessagingHosts/com.graft.native_host.json"));
}

/** Xvfb when there is no display, so a headless VPS still draws a real 1440x720 window. */
async function screen(width, height) {
  if (process.platform !== "linux" || process.env.DISPLAY) return { env: {}, stop() {} };
  const display = DEFAULT_DISPLAY;
  const number = display.replace(":", "");
  const socket = `/tmp/.X11-unix/X${number}`;
  if (!NodeFS.existsSync(socket)) {
    const xvfb = NodeChildProcess.spawn(
      "Xvfb",
      [display, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"],
      { stdio: "ignore" },
    );
    xvfb.unref();
    for (let waited = 0; waited < 40; waited += 1) {
      if (NodeFS.existsSync(socket)) break;
      await sleep(100);
    }
  }
  return {
    env: { DISPLAY: display },
    stop() {
      // Leave Xvfb alone: other staging runs on this display may still be alive.
    },
  };
}

/** Chrome, launched like a person launches it, plus a CDP port a drive script can read. */
export async function launchChrome({ profile, width = 1440, height = 720, url }) {
  const display = await screen(width, height);
  const chrome = NodeChildProcess.spawn(
    chromePath(),
    [
      `--user-data-dir=${profile}`,
      `--load-extension=${NodePath.join(REPO, "apps/chrome-extension/native-dist")}`,
      `--disable-extensions-except=${NodePath.join(REPO, "apps/chrome-extension/native-dist")}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      "--lang=en-US",
      "--force-device-scale-factor=1",
      "--disable-features=NtpFooter,TabGroupsSaveV2,TabGroupsSaveUIUpdate,TabGroupSyncServiceDesktopMigration",
      `--window-size=${width},${height + 90}`,
      "--window-position=0,0",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      url,
    ],
    { env: { ...process.env, ...display.env }, stdio: "ignore" },
  );
  const portFile = NodePath.join(profile, "DevToolsActivePort");
  let port;
  for (let waited = 0; waited < 120; waited += 1) {
    if (NodeFS.existsSync(portFile)) {
      port = Number(NodeFS.readFileSync(portFile, "utf8").split("\n")[0]);
      if (port) break;
    }
    await sleep(100);
  }
  if (!port) {
    chrome.kill();
    display.stop();
    throw new Error("Chrome never wrote DevToolsActivePort.");
  }
  return {
    port,
    env: { ...process.env, ...display.env },
    close() {
      chrome.kill("SIGTERM");
      display.stop();
    },
  };
}

/** Playwright over CDP. Returns the browser and the Graft page to drive. */
export async function openBrowser(port) {
  const require = NodeModule.createRequire(NodePath.join(REPO, "browser/package.json"));
  const { chromium } = require("playwright-core");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const extension = (page) => page.url().startsWith(`chrome-extension://${EXTENSION_ID}/`);
  let page = context.pages().find(extension);
  if (!page) {
    page = await context.newPage();
    await page.goto(`chrome-extension://${EXTENSION_ID}/home.html?host=panel`);
  }
  return { browser, context, page };
}

/** A CLI call in the staging environment (the live daemon, the same install a user has). */
export function graft(args, env = process.env) {
  return NodeChildProcess.execFileSync("graft", args, {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

/** Open the Graft cursor box on the page in front, as a person does with Alt+Shift+Space. */
export function summonOrb(env) {
  try {
    const ids = NodeChildProcess.execFileSync(
      "xdotool",
      ["search", "--onlyvisible", "--class", "chrome"],
      { env, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    const window = ids.at(-1);
    if (window) NodeChildProcess.execFileSync("xdotool", ["windowactivate", "--sync", window], { env });
  } catch {
    // No window manager on a bare Xvfb; send the key to whatever has focus.
  }
  NodeChildProcess.execFileSync("xdotool", ["key", "--clearmodifiers", "alt+shift+space"], {
    env,
    stdio: "ignore",
  });
}

export async function waitFor(check, timeout = 60_000) {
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
