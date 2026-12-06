import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDirectory } from "../paths.js";
import { flag, type Args } from "../args.js";
import { out } from "../output.js";
import type { Command } from "../usage.js";
import {
  clearProxyConfig,
  prepareProxy,
  proxyConfigFromFlags,
  proxyPlan,
  readProxyConfig,
  saveProxyConfig,
  type ProxyConfig,
} from "./proxy.js";

// A browser profile Graft owns: a fresh user-data directory, its own DNS-over-HTTPS setting, no
// extensions, and a launcher that keeps it away from the user's own Chrome. Codecs are a property
// of the browser binary, not the profile: a Chrome for Testing build has no proprietary codecs;
// point CHROME_PATH at branded Chrome when a site needs them.
//
// The launcher passes no automation flags (no --enable-automation, --remote-debugging-port,
// --headless, --disable-blink-features or --user-agent override): real Chrome with a clean
// navigator, so a bot check scores it like the user's browser.

export function profileDirectory(): string {
  return join(dataDirectory(), "profile");
}

export interface ProfileLaunchOptions {
  proxy?: ProxyConfig | undefined;
}

export function profileArgs(
  directory: string,
  url?: string,
  options: ProfileLaunchOptions = {},
): string[] {
  const plan = proxyPlan(directory, options.proxy);
  return [
    `--user-data-dir=${directory}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-component-extensions-with-background-pages",
    "--disable-sync",
    ...plan.args,
    ...(url ? [url] : []),
  ];
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  process.platform === "win32"
    ? join(process.env.PROGRAMFILES ?? "", "Google/Chrome/Application/chrome.exe")
    : undefined,
  process.platform === "win32"
    ? join(process.env["PROGRAMFILES(X86)"] ?? "", "Google/Chrome/Application/chrome.exe")
    : undefined,
  process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : undefined,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter((path): path is string => Boolean(path));

function chromePath(): string {
  const found = CHROME_CANDIDATES.find((path) => existsSync(path));
  if (!found)
    throw new Error(
      "CHROME_NOT_FOUND: set CHROME_PATH to a Chrome binary, or install Google Chrome.",
    );
  return found;
}

async function install(): Promise<void> {
  const directory = profileDirectory();
  await mkdir(directory, { recursive: true });
  const preferences = {
    dns_over_https: { mode: "secure", templates: "https://chrome.cloudflare-dns.com/dns-query" },
    profile: { exit_type: "Normal", exited_cleanly: true },
    browser: { has_seen_welcome_page: true },
  };
  await writeFile(join(directory, "Preferences"), JSON.stringify(preferences, null, 2), "utf8");
  out(`Profile ready at ${directory}`);
  out("DNS-over-HTTPS is on; extensions are disabled; it is not the user's Chrome profile.");
}

/** Launch flags for proxy routing, on top of the profile's saved settings. */
function launchProxy(args: Args, saved: ProxyConfig | undefined): ProxyConfig | undefined {
  const rules = [
    ...(flag(args, "proxy-rule") ? [String(flag(args, "proxy-rule"))] : []),
    ...(flag(args, "proxy-rules") ? String(flag(args, "proxy-rules")).split(/[;\n]/) : []),
  ]
    .map((rule) => rule.trim())
    .filter(Boolean);
  const fromFlags = proxyConfigFromFlags({
    server: flag(args, "proxy-server"),
    pacUrl: flag(args, "proxy-pac-url"),
    rules,
  });
  if (!fromFlags) return saved;
  return { ...saved, ...fromFlags };
}

async function launch(args: Args): Promise<number> {
  const directory = profileDirectory();
  await mkdir(directory, { recursive: true });
  const url = flag(args, "url");
  const saved = await readProxyConfig(directory);
  const proxy = launchProxy(args, saved);
  const proxyArgs = await prepareProxy(directory, proxy);
  const child = spawn(
    chromePath(),
    profileArgs(directory, url ? String(url) : undefined, {
      ...(proxy ? { proxy } : {}),
    }),
    {
      detached: true,
      stdio: "ignore",
    },
  );
  child.unref();
  out(
    `Launched the managed profile (${directory})${url ? ` at ${String(url)}` : ""}` +
      `${proxyArgs.length ? ` with ${proxyArgs.length} proxy flag${proxyArgs.length === 1 ? "" : "s"}` : ""}.`,
  );
  return 0;
}

/** `profile proxy set|show|clear`: the routing every later launch of this profile uses. */
async function proxyCommand(args: Args): Promise<number> {
  const directory = profileDirectory();
  await mkdir(directory, { recursive: true });
  const action = args.positional[1] ?? "show";
  if (action === "show") {
    const saved = await readProxyConfig(directory);
    out(saved ? JSON.stringify(saved, null, 2) : "No proxy saved for this profile (direct).");
    return 0;
  }
  if (action === "clear") {
    await clearProxyConfig(directory);
    out("Proxy settings cleared; the next launch goes direct.");
    return 0;
  }
  if (action === "set") {
    const proxy = launchProxy(args, undefined);
    if (!proxy)
      throw new Error(
        "INVALID_INPUT: proxy set needs --proxy-server, --proxy-pac-url or --proxy-rule",
      );
    const saved = await saveProxyConfig(directory, proxy);
    out(`Proxy saved: ${JSON.stringify(saved)}`);
    return 0;
  }
  throw new Error("Usage: browserkit profile proxy set|show|clear [--proxy-server ...]");
}

async function profile(args: Args): Promise<number> {
  const action = args.positional[0] ?? "path";
  if (action === "path") {
    out(profileDirectory());
    return 0;
  }
  if (action === "install") {
    await install();
    return 0;
  }
  if (action === "launch") return launch(args);
  if (action === "proxy") return proxyCommand(args);
  throw new Error(
    "Usage: browserkit profile path|install|launch|proxy [--url <url>] [--proxy-server ...] [--proxy-rule ...]",
  );
}

export const profileCommand: Command = {
  name: "profile",
  group: "Browser",
  summary: "a browser profile Graft owns: fresh, DoH, no extensions",
  help: `Usage: browserkit profile path
       browserkit profile install
       browserkit profile launch [--url <url>] [--proxy-server <scheme://host:port>]
                                 [--proxy-pac-url <url>] [--proxy-rule <pattern=proxy>]
       browserkit profile proxy set|show|clear [--proxy-server ...] [--proxy-rule ...]

A fresh Chrome profile under browserkit's data folder, separate from the user's own. install writes
its Preferences (secure DNS-over-HTTPS, no welcome page); launch starts Chrome with
--user-data-dir, --disable-extensions and no first-run screens. Set CHROME_PATH to choose the
binary. Codecs come from the binary: branded Chrome has them, Chrome for Testing does not.

Proxy routing: --proxy-server sends every site through one proxy; --proxy-rule
'*.gov.in=socks5://127.0.0.1:1080' compiles a local PAC file that routes only matching hosts
(SOCKS5 resolves DNS at the proxy), and --proxy-pac-url points at your own PAC. profile proxy set
saves the settings for every later launch, show prints them, clear removes them. Launch flags
override saved settings.`,
  run: profile,
};

export function profileCommands(): Command[] {
  return [profileCommand];
}
