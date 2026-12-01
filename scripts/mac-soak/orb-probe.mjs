import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cdpCall, cdpTargets, delay, execAsync, waitFor } from "./cli-exec.mjs";

// macOS-side capture and the deterministic probes the cursor-box test needs: real keystrokes
// through System Events, real pointer clicks through CDP, and the overlay's own state attributes.

const ORB_ATTRS = ["data-open", "data-folded", "data-run", "data-handoff"];

export async function captureMacScreen(outPath) {
  if (process.platform !== "darwin") return { captured: false, reason: "not-darwin" };
  const res = await execAsync("screencapture", ["-x", outPath], { timeoutMs: 15_000 });
  return { captured: res.code === 0, path: outPath, stderr: res.stderr.trim() };
}

export async function captureCdpPage(cdpPort, urlNeedle, outPath) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const target = targets.find((item) => String(item.url ?? "").includes(urlNeedle)) ?? targets[0];
  if (!target?.webSocketDebuggerUrl) return { captured: false, reason: "no-cdp-target" };
  const shot = await cdpCall(target.webSocketDebuggerUrl, "Page.captureScreenshot", {
    format: "png",
  });
  if (!shot?.data) return { captured: false, reason: "empty-screenshot" };
  await writeFile(outPath, Buffer.from(shot.data, "base64"));
  return { captured: true, path: outPath, targetUrl: target.url };
}

export function runAppleScript(lines, timeoutMs = 20_000) {
  return execAsync("osascript", ["-e", lines.join("\n")], { timeoutMs });
}

export function activateChrome() {
  return runAppleScript(['tell application "Google Chrome for Testing" to activate', "delay 0.4"]);
}

/** Alt+Shift+Space is the extension's summon shortcut on macOS. */
export function pressSummonShortcut() {
  return runAppleScript([
    'tell application "Google Chrome for Testing" to activate',
    "delay 0.3",
    'tell application "System Events"',
    "  key code 49 using {option down, shift down}",
    "end tell",
  ]);
}

export function pressKey(code) {
  return runAppleScript(['tell application "System Events"', `  key code ${code}`, "end tell"]);
}

export function typeText(text) {
  return runAppleScript([
    'tell application "System Events"',
    `  keystroke ${JSON.stringify(text)}`,
    "end tell",
  ]);
}

export async function pageTarget(cdpPort, urlNeedle) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  return (
    targets.find((item) => String(item.url ?? "").includes(urlNeedle)) ??
    targets.find((item) => String(item.type ?? "") === "page")
  );
}

export async function evaluateInPage(cdpPort, urlNeedle, expression) {
  const target = await pageTarget(cdpPort, urlNeedle);
  if (!target?.webSocketDebuggerUrl) return undefined;
  const reply = await cdpCall(target.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return reply?.result?.value;
}

export function probeOrb(cdpPort, urlNeedle) {
  const attrs = JSON.stringify(ORB_ATTRS);
  const expression = `(() => {
    const attrs = ${attrs};
    const hosts = [...document.querySelectorAll("div")].filter((el) =>
      attrs.some((name) => el.hasAttribute(name)),
    );
    const host = hosts[0];
    if (!host) return { found: false };
    const state = { found: true };
    for (const name of attrs) state[name.slice(5)] = host.hasAttribute(name);
    state.hitPoint = null;
    for (let y = 12; y < innerHeight - 4 && !state.hitPoint; y += 8) {
      for (let x = 8; x < innerWidth - 4; x += 8) {
        if (document.elementFromPoint(x, y) === host) { state.hitPoint = { x, y }; break; }
      }
    }
    state.viewport = { width: innerWidth, height: innerHeight };
    return state;
  })()`;
  return evaluateInPage(cdpPort, urlNeedle, expression);
}

export async function waitForOrb(cdpPort, urlNeedle, predicate, timeoutMs = 20_000) {
  return waitFor(
    async () => {
      const state = await probeOrb(cdpPort, urlNeedle).catch(() => undefined);
      return state && predicate(state) ? state : undefined;
    },
    timeoutMs,
    500,
  );
}

/** A real CDP pointer click: the tuck-on-outside-click and pill-reopen paths are the page's own. */
export async function clickPage(cdpPort, urlNeedle, x, y) {
  const target = await pageTarget(cdpPort, urlNeedle);
  if (!target?.webSocketDebuggerUrl) return false;
  const base = { x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 };
  try {
    await cdpCall(target.webSocketDebuggerUrl, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: base.x,
      y: base.y,
    });
    await cdpCall(target.webSocketDebuggerUrl, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...base,
    });
    await cdpCall(target.webSocketDebuggerUrl, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...base,
    });
    return true;
  } finally {
    await delay(50);
  }
}

/** The orb iframe is an extension page; when Chrome lists it, its text names "Stopped", labels and so on. */
export async function readOrbFrameText(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const frame = targets.find((item) => String(item.url ?? "").includes("/orb.html"));
  if (!frame?.webSocketDebuggerUrl) return "";
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: "document.body ? document.body.innerText : ''",
    returnByValue: true,
  });
  return String(reply?.result?.value ?? "");
}

export async function waitForOrbFrameText(cdpPort, pattern, timeoutMs = 20_000) {
  return waitFor(
    async () => {
      const text = await readOrbFrameText(cdpPort).catch(() => "");
      return pattern.test(text) ? text : undefined;
    },
    timeoutMs,
    750,
  );
}

export function screenshotPath(ctx, name) {
  return join(ctx.outDir, "screenshots", `${name}.png`);
}

/** Retina screen capture plus the matching CDP page capture, as one recorded proof. */
export async function captureProof(ctx, name, urlNeedle) {
  const screen = await captureMacScreen(screenshotPath(ctx, name));
  const page = await captureCdpPage(ctx.cdpPort, urlNeedle, screenshotPath(ctx, `${name}-cdp`));
  return {
    name,
    screen: screen.captured ? screen.path : null,
    page: page.captured ? page.path : null,
  };
}
