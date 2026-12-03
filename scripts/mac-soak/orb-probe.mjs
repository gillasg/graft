import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cdpCall, cdpTargets, delay, execAsync, waitFor } from "./cli-exec.mjs";

// macOS-side capture and the deterministic probes the cursor-box test needs: real keystrokes
// through System Events, real pointer clicks through CDP, and the overlay's own state attributes.

const ORB_ATTRS = ["data-open", "data-folded", "data-run", "data-handoff", "data-ask"];
/** The overlay host's opaque marker: it is there whether the box is open, folded or tucked. */
const ORB_HOST = '[data-v-7f3a2c1e="u"]';

export async function captureMacScreen(outPath) {
  if (process.platform !== "darwin") return { captured: false, reason: "not-darwin" };
  const res = await execAsync("screencapture", ["-x", outPath], { timeoutMs: 15_000 });
  return { captured: res.code === 0, path: outPath, stderr: res.stderr.trim() };
}

export async function captureCdpPage(cdpPort, urlNeedle, outPath, ws) {
  let target;
  if (ws) target = { webSocketDebuggerUrl: ws, url: urlNeedle };
  else {
    const targets = await cdpTargets(cdpPort).catch(() => []);
    target = targets.find((item) => String(item.url ?? "").includes(urlNeedle)) ?? targets[0];
  }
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

/** `.../Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` → the bundle. */
export function chromeBundlePath(chromePath) {
  const text = String(chromePath ?? "");
  const at = text.indexOf(".app/Contents/MacOS/");
  return at > 0 ? text.slice(0, at + 4) : undefined;
}

/** Opens the bundle by path so LaunchServices registers it, then falls back to its name. */
export async function activateChrome(chromePath) {
  const bundle = chromeBundlePath(chromePath);
  if (bundle) {
    const opened = await execAsync("open", ["-a", bundle], { timeoutMs: 15_000 });
    if (opened.code === 0) return opened;
  }
  return runAppleScript(['tell application "Google Chrome for Testing" to activate', "delay 0.4"]);
}

/** Fails fast with the reason when System Events keystrokes need a permission this runner lacks. */
export async function probeMacAutomation() {
  if (process.platform !== "darwin") return { ok: false, error: "not-macos" };
  const res = await runAppleScript([
    'tell application "System Events" to get name of first process',
  ]);
  if (res.code === 0) return { ok: true };
  return {
    ok: false,
    error: res.stderr.trim().slice(-300) || `osascript exited ${res.code}`,
  };
}

/** Alt+Shift+Space is the extension's summon shortcut on macOS. */
export async function pressSummonShortcut(chromePath) {
  await activateChrome(chromePath);
  await delay(300);
  return runAppleScript([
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

async function evaluateOn(ws, expression) {
  if (!ws) return undefined;
  const reply = await cdpCall(ws, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return reply?.result?.value;
}

export async function evaluateInPage(cdpPort, urlNeedle, expression) {
  const target = await pageTarget(cdpPort, urlNeedle);
  return evaluateOn(target?.webSocketDebuggerUrl, expression);
}

/** Brings one specific tab to the front, so the app-level keystrokes land in it. */
export async function focusPage(cdpPort, urlNeedle, ws) {
  const target = ws ? { webSocketDebuggerUrl: ws } : await pageTarget(cdpPort, urlNeedle);
  if (!target?.webSocketDebuggerUrl) return false;
  await cdpCall(target.webSocketDebuggerUrl, "Page.bringToFront").catch(() => undefined);
  return true;
}

const ORB_EXPRESSION = `(() => {
  const attrs = ${JSON.stringify(ORB_ATTRS)};
  const hosts = [...document.querySelectorAll(${JSON.stringify(ORB_HOST)})];
  const fallback = [...document.querySelectorAll("div")].filter((el) =>
    attrs.some((name) => el.hasAttribute(name)),
  );
  const host = hosts[0] ?? fallback[0];
  if (!host) return { found: false };
  const state = { found: true };
  for (const name of attrs) state[name.slice(5)] = host.hasAttribute(name);
  state.hitPoint = null;
  // The overlay's host can cover the viewport while only its pill is clickable, so a top-left
  // scan misses the tucked bar docked near an edge. Prefer the host's own box, else the page.
  const own = host.getBoundingClientRect();
  const narrow = own.width < innerWidth * 0.9 || own.height < innerHeight * 0.9;
  const x0 = narrow ? Math.max(2, own.left) : 2;
  const y0 = narrow ? Math.max(2, own.top) : 2;
  const x1 = narrow ? Math.min(innerWidth - 2, own.right) : innerWidth - 2;
  const y1 = narrow ? Math.min(innerHeight - 2, own.bottom) : innerHeight - 2;
  const owned = (node) =>
    node === host || Boolean(node && node.getRootNode && node.getRootNode().host === host);
  for (let y = y0; y < y1 && !state.hitPoint; y += 12) {
    for (let x = x0; x < x1; x += 12) {
      if (owned(document.elementFromPoint(x, y))) { state.hitPoint = { x, y }; break; }
    }
  }
  state.viewport = { width: innerWidth, height: innerHeight };
  return state;
})()`;

/** Every matching tab's overlay state: the same page can be open in more than one tab. */
export async function probeOrbStates(cdpPort, urlNeedle) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const matching = targets.filter((item) => String(item.url ?? "").includes(urlNeedle));
  const pages = (matching.length ? matching : targets).filter(
    (item) => item.webSocketDebuggerUrl && (item.type === "page" || !item.type),
  );
  const states = [];
  for (const target of pages) {
    const state = await evaluateOn(target.webSocketDebuggerUrl, ORB_EXPRESSION).catch(
      () => undefined,
    );
    if (state?.found)
      states.push({ ...state, ws: target.webSocketDebuggerUrl, tabUrl: target.url });
  }
  return states;
}

function bestOrbState(states) {
  return states.find((state) => state.open || state.handoff || state.run) ?? states[0];
}

export async function probeOrb(cdpPort, urlNeedle) {
  return bestOrbState(await probeOrbStates(cdpPort, urlNeedle));
}

export async function waitForOrb(cdpPort, urlNeedle, predicate, timeoutMs = 20_000) {
  return waitFor(
    async () => {
      const states = await probeOrbStates(cdpPort, urlNeedle).catch(() => []);
      return states.find((state) => predicate(state));
    },
    timeoutMs,
    500,
  );
}

/** A real CDP pointer click: the tuck-on-outside-click and pill-reopen paths are the page's own. */
export async function clickPage(cdpPort, urlNeedle, x, y, ws) {
  const target = ws ? { webSocketDebuggerUrl: ws } : await pageTarget(cdpPort, urlNeedle);
  if (!target?.webSocketDebuggerUrl) return false;
  const base = { x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 };
  const send = (type) =>
    cdpCall(target.webSocketDebuggerUrl, "Input.dispatchMouseEvent", { type, ...base });
  try {
    await send("mouseMoved");
    await send("mousePressed");
    await send("mouseReleased");
    return true;
  } finally {
    await delay(50);
  }
}

/** The folded working bar opens the transcript when clicked: a click on the bar itself. */
export async function clickOrbBar(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const frame = targets.find((item) => String(item.url ?? "").includes("/orb.html"));
  if (!frame?.webSocketDebuggerUrl) return false;
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: `(() => {
      const bar = document.querySelector(".isl-bar");
      if (!bar) return false;
      bar.click();
      return true;
    })()`,
    returnByValue: true,
  });
  return reply?.result?.value === true;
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

/**
 * The composer's own value and focus, read from the box's frame instead of the clipboard.
 * Cmd+A / Cmd+C needed the frontmost app and a focused field; when either slipped, a kept draft
 * looked lost. The field itself is the truth.
 */
export async function readOrbField(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const frame = targets.find((item) => String(item.url ?? "").includes("/orb.html"));
  if (!frame?.webSocketDebuggerUrl) return undefined;
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: `(() => {
      const box = document.getElementById("prompt");
      return box ? { value: box.value, focused: document.activeElement === box } : null;
    })()`,
    returnByValue: true,
  });
  return reply?.result?.value ?? undefined;
}

/** Puts the caret in the box's own composer, so the next keystrokes land in it, not the page. */
export async function focusOrbField(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const frame = targets.find((item) => String(item.url ?? "").includes("/orb.html"));
  if (!frame?.webSocketDebuggerUrl) return false;
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: `(() => {
      const box = document.getElementById("prompt");
      if (!box) return false;
      box.focus();
      return document.activeElement === box;
    })()`,
    returnByValue: true,
  });
  return reply?.result?.value === true;
}

/** Sets the composer's value through the box's own input event: no clipboard, no stray keys. */
export async function setOrbField(cdpPort, text) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const frame = targets.find((item) => String(item.url ?? "").includes("/orb.html"));
  if (!frame?.webSocketDebuggerUrl) return false;
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: `(() => {
      const box = document.getElementById("prompt");
      if (!box) return false;
      box.value = ${JSON.stringify(text)};
      box.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`,
    returnByValue: true,
  });
  return reply?.result?.value === true;
}

export async function waitForOrbField(cdpPort, predicate, timeoutMs = 8000) {
  return waitFor(
    async () => {
      const field = await readOrbField(cdpPort).catch(() => undefined);
      return field && predicate(field) ? field : undefined;
    },
    timeoutMs,
    250,
  );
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
export async function captureProof(ctx, name, urlNeedle, ws) {
  const screen = await captureMacScreen(screenshotPath(ctx, name));
  const page = await captureCdpPage(ctx.cdpPort, urlNeedle, screenshotPath(ctx, `${name}-cdp`), ws);
  return {
    name,
    screen: screen.captured ? screen.path : null,
    page: page.captured ? page.path : null,
  };
}
