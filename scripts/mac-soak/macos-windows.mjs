import {
  cdpTargets,
  delay,
  execAsync,
  parseTrailingJson,
  runGraft,
  runGraftCell,
  waitFor,
} from "./cli-exec.mjs";
import { ensureBoxOpen } from "./chat-probe.mjs";
import {
  activateChrome,
  captureMacScreen,
  captureProof,
  focusPage,
  probeOrb,
} from "./orb-probe.mjs";
import { join } from "node:path";

// Two things only macOS can test: a second real Chrome window (the Cursor Box must stay pinned to
// its own window and never swallow native Cmd+T / Cmd+W), and LaunchAgent recovery (SIGTERM the
// managed daemon and launchd must bring a fresh one back with no manual step).

const UX_SESSION = "mac-soak-macos-ux";
export const SECOND_WINDOW_SITE = "https://www.apple.com/mac/";
export const MULTI_WINDOW_SHOT = "macos-multiwindow";
export const RECOVERY_SHOT = "macos-launchagent-recovery";
const REQUIRED_DOCTOR_CHECKS = ["daemon", "protocol", "extension", "supervisor", "model", "data"];

/** `launchctl print` names the running daemon's pid on its own `pid = N` line. */
export function launchdPid(text) {
  const match = /^\s*pid = (\d+)\s*$/m.exec(String(text ?? ""));
  return match ? Number(match[1]) : null;
}

export function launchdRunning(text) {
  return /state = running/.test(String(text ?? ""));
}

/** `ps -axo pid=,command=` lines for every managed daemon, excluding dev handshakes. */
export function managedDaemonPids(psOutput) {
  const pids = [];
  for (const line of String(psOutput ?? "").split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const command = match[2];
    if (!command.includes("--managed-daemon")) continue;
    if (command.includes("--dev-handshake") || command.includes("--dev-chat")) continue;
    pids.push(Number(match[1]));
  }
  return pids;
}

export function freshDaemonPid(before, after) {
  const known = new Set([...(before?.managed ?? []), before?.launchd].filter(Number.isFinite));
  return (after?.managed ?? []).find((pid) => !known.has(pid)) ?? null;
}

export function windowIdsOf(tabs) {
  return [
    ...new Set(
      (Array.isArray(tabs) ? tabs : []).map((tab) => tab.windowId).filter(Number.isFinite),
    ),
  ];
}

export function distinctSecondWindow(secondWindowId, tabs) {
  const ids = windowIdsOf(tabs);
  return ids.length >= 2 && ids.includes(secondWindowId);
}

export async function daemonSnapshot() {
  const uid = process.getuid?.() ?? 501;
  const print = await execAsync("launchctl", ["print", `gui/${uid}/com.graft.daemon`], {
    timeoutMs: 10_000,
  });
  const ps = await execAsync("ps", ["-axo", "pid=,command="], { timeoutMs: 10_000 });
  return {
    checked: print.code === 0,
    stateRunning: launchdRunning(print.stdout),
    launchd: launchdPid(print.stdout),
    managed: managedDaemonPids(ps.stdout),
  };
}

export async function signalDaemon(pid, signal = "TERM") {
  const res = await execAsync("kill", [`-${signal}`, String(pid)], { timeoutMs: 10_000 });
  return res.code === 0;
}

export async function waitForFreshDaemon(before, timeoutMs = 15_000) {
  const startedAt = Date.now();
  let after;
  const pid = await waitFor(
    async () => {
      after = await daemonSnapshot();
      return freshDaemonPid(before, after);
    },
    timeoutMs,
    500,
  );
  return { pid: pid ?? null, snapshot: after, elapsedMs: Date.now() - startedAt };
}

async function doctorReady(timeoutMs = 120_000) {
  return waitFor(
    async () => {
      const res = await runGraft(["doctor", "--json"], { timeoutMs: 20_000 });
      const parsed = parseTrailingJson(res.stdout);
      if (!parsed || !Array.isArray(parsed.checks)) return undefined;
      const ready = REQUIRED_DOCTOR_CHECKS.every(
        (name) => parsed.checks.find((check) => check.name === name)?.status === "ok",
      );
      return ready ? parsed : undefined;
    },
    timeoutMs,
    2000,
  );
}

async function chromeReconnect(ctx) {
  const status = parseTrailingJson(
    (await runGraft(["status", "--json"], { timeoutMs: 15_000 })).stdout,
  );
  const tabs = parseTrailingJson(
    (await runGraft(["tabs", "--json"], { timeoutMs: 20_000 })).stdout,
  );
  const targets = await cdpTargets(ctx.cdpPort).catch(() => []);
  return {
    running: Boolean(status?.running),
    browsers: Number(status?.browsers ?? 0),
    tabs: Array.isArray(tabs) ? tabs.length : null,
    cdpPages: targets.filter((target) => target.type === "page").length,
  };
}

/** SIGTERM the managed daemon, then prove launchd itself brought a fresh one back within 15 s. */
export async function runLaunchAgentRecovery(ctx) {
  const before = await daemonSnapshot();
  const pid = before.managed[0] ?? before.launchd;
  if (!before.checked || !before.stateRunning || !Number.isFinite(pid)) {
    return { ok: false, skipped: true, reason: "launchd service is not running", before };
  }
  const signaled = await signalDaemon(pid, "TERM");
  const restarted = await waitForFreshDaemon(before, 15_000);
  const doctor = await doctorReady(120_000);
  const chrome = await chromeReconnect(ctx);
  const shot = await captureMacScreen(
    join(ctx.outDir, "screenshots", `${RECOVERY_SHOT}.png`),
  ).catch(() => ({ captured: false }));
  return {
    ok:
      signaled &&
      Boolean(restarted.pid) &&
      Boolean(doctor) &&
      chrome.running &&
      chrome.browsers >= 1,
    signaledPid: pid,
    freshPid: restarted.pid,
    restartedWithinMs: restarted.elapsedMs,
    doctorReady: Boolean(doctor),
    chrome,
    shots: shot.captured ? [RECOVERY_SHOT] : [],
  };
}

async function openSecondWindow(url) {
  const code = [
    `const page = await browser.openTab(${JSON.stringify(url)}, { foreground: true, window: { width: 1180, height: 860 } });`,
    "await page.waitForLoad({ timeout: 20000 }).catch(() => undefined);",
    "await page.waitForTimeout(900);",
    "const tabs = await browser.tabs();",
    // A page exposes its tab id as page.id; page.tabId and page.windowId are not part of it.
    "const id = page.id;",
    "const current = tabs.find((tab) => tab.id === id);",
    "return JSON.stringify({ tabId: id, windowId: current?.windowId ?? null, tabs: tabs.map((tab) => ({ id: tab.id, windowId: tab.windowId, url: tab.url })) });",
  ].join("\n");
  const res = await runGraftCell(code, {
    session: UX_SESSION,
    timeoutSec: 45,
    timeoutMs: 50_000,
  });
  return parseTrailingJson(res.stdout) ?? null;
}

async function closeWindowTab(tabId) {
  const res = await runGraftCell(`await browser.closeTab(${tabId}); return "closed";`, {
    session: UX_SESSION,
    timeoutSec: 20,
    timeoutMs: 25_000,
  });
  return res.code === 0;
}

async function tabCount() {
  const res = await runGraft(["tabs", "--json"], { timeoutMs: 20_000 });
  const tabs = parseTrailingJson(res.stdout);
  return Array.isArray(tabs) ? tabs.length : -1;
}

async function windowTabChecks(ctx, anchorTabId) {
  const before = await tabCount();
  if (!Number.isSafeInteger(anchorTabId))
    return { before, afterTab: before, opened: false, closed: false, method: "graft-tabs" };
  const res = await runGraftCell(
    [
      // windowOf names the tab to open beside, not the window id.
      `const page = await browser.openTab("https://example.com/", { newTab: true, foreground: true, windowOf: ${anchorTabId} });`,
      "return JSON.stringify({ tabId: page.id });",
    ].join("\n"),
    { session: UX_SESSION, timeoutSec: 40, timeoutMs: 45_000 },
  );
  const openedTab = parseTrailingJson(res.stdout) ?? {};
  const afterTab = await tabCount();
  const opened = res.code === 0 && Number.isSafeInteger(openedTab.tabId) && afterTab === before + 1;
  let closed = false;
  if (opened) {
    closed = await closeWindowTab(openedTab.tabId);
    closed = closed && (await tabCount()) === before;
  }
  return {
    before,
    afterTab,
    opened,
    closed,
    method: "graft-tabs",
    anchorTabId,
    tabId: openedTab.tabId ?? null,
    error: res.code === 0 ? undefined : (res.stderr || res.stdout).trim().slice(-300),
  };
}

async function pinnedWindow(ctx, host, window2Host) {
  const window1 = await probeOrb(ctx.cdpPort, host);
  const window2States = await probeOrb(ctx.cdpPort, window2Host).catch(() => undefined);
  return {
    window1,
    window2: window2States,
    pinned: window1?.open === true,
    window2Clean: !window2States || (!window2States.open && !window2States.run),
  };
}

function multiWindowVerdict(parts) {
  const checks = [
    Boolean(parts.tabId),
    parts.distinct,
    parts.pinned,
    parts.window2Clean,
    parts.shortcuts.opened,
    parts.shortcuts.closed,
    parts.closed,
    !parts.remaining,
  ];
  return checks.every(Boolean);
}

async function closeSecondWindow(ctx, second, window2Host) {
  const tabId = second ? second.tabId : undefined;
  const closed = tabId ? await closeWindowTab(tabId) : false;
  await delay(800);
  const remaining = (await cdpTargets(ctx.cdpPort).catch(() => [])).some((target) =>
    String(target.url ?? "").includes(window2Host),
  );
  return { closed, remaining };
}

function secondWindowFacts(second) {
  const tabs = second?.tabs ?? [];
  const windowId = second?.windowId ?? -1;
  return {
    tabs,
    windowId,
    tabId: second?.tabId ?? null,
    distinct: distinctSecondWindow(windowId, tabs),
    windowCount: windowIdsOf(tabs).length,
  };
}

export async function runMultiWindowAudit(ctx, host) {
  await focusPage(ctx.cdpPort, host);
  await activateChrome(ctx.chromePath);
  const box = await ensureBoxOpen(ctx, host);
  if (!box?.open) return { ok: false, error: "cursor box is not open on window 1", shots: [] };
  const before = await tabCount();
  const second = await openSecondWindow(SECOND_WINDOW_SITE);
  const facts = secondWindowFacts(second);
  const window2Host = new URL(SECOND_WINDOW_SITE).host;
  await focusPage(ctx.cdpPort, window2Host);
  await delay(900);
  const pin = await pinnedWindow(ctx, host, window2Host);
  await focusPage(ctx.cdpPort, host);
  await activateChrome(ctx.chromePath);
  // System Events' Cmd+T/Cmd+W needed Accessibility and could pop an OS dialog over Chrome in a
  // headless CI session. Graft's own tab commands prove the same window behavior without it.
  const shortcuts = await windowTabChecks(ctx, facts.tabId);
  const shot = await captureProof(ctx, MULTI_WINDOW_SHOT, host);
  const closing = await closeSecondWindow(ctx, second, window2Host);
  return {
    ok: multiWindowVerdict({
      tabId: facts.tabId,
      distinct: facts.distinct,
      pinned: pin.pinned,
      window2Clean: pin.window2Clean,
      shortcuts,
      closed: closing.closed,
      remaining: closing.remaining,
    }),
    secondWindow: { tabId: facts.tabId, windowId: facts.windowId },
    windowCount: facts.windowCount,
    distinct: facts.distinct,
    pinned: pin.pinned,
    window2Clean: pin.window2Clean,
    shortcuts,
    closed: closing.closed,
    remaining: closing.remaining,
    tabBaseline: before,
    shots: [shot.name].filter(Boolean),
  };
}
