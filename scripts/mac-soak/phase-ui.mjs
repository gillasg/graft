import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  cdpCall,
  cdpTargets,
  delay,
  execAsync,
  parseTrailingJson,
  resolveGraftCommand,
  runGraft,
} from "./cli-exec.mjs";

async function captureMacScreen(outPath) {
  if (process.platform !== "darwin") return { captured: false, reason: "not-darwin" };
  const res = await execAsync("screencapture", ["-x", outPath], { timeoutMs: 15_000 });
  return { captured: res.code === 0, path: outPath, stderr: res.stderr.trim() };
}

async function captureCdpPage(cdpPort, urlNeedle, outPath) {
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

async function summonCursorBoxMac() {
  if (process.platform !== "darwin") return { attempted: false };
  const script = [
    'tell application "Google Chrome for Testing" to activate',
    "delay 0.5",
    'tell application "System Events"',
    '  tell process "Google Chrome for Testing"',
    "    try",
    "      set position of window 1 to {40, 40}",
    "      set size of window 1 to {1400, 900}",
    "    end try",
    "  end tell",
    "  key code 49 using {option down, shift down}",
    "end tell",
  ].join("\n");
  const res = await execAsync("osascript", ["-e", script], { timeoutMs: 15_000 });
  return { attempted: true, ok: res.code === 0, stderr: res.stderr.trim() };
}

async function readExtensionId(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  const ext = targets.find((t) => String(t.url ?? "").startsWith("chrome-extension://"));
  if (!ext?.url) return "npcdopokfkpfmepknhoecppgdgmkmihh";
  return new URL(ext.url).host;
}

async function runLiveTask(model, thinking) {
  const prompt = "Open https://example.com and reply with ONLY its exact H1 heading text.";
  const args = [
    "run",
    prompt,
    "--model",
    model,
    "--thinking",
    thinking,
    "--timeout",
    "3",
    "--json",
  ];
  const res = await runGraft(args, { timeoutMs: 190_000 });
  const parsed = parseTrailingJson(res.stdout);
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  return {
    ok: res.code === 0 && first?.status === "finished",
    chatResult: first ? { ...first, model } : undefined,
    exitCode: res.code,
  };
}

function startStreamedGraftRun(prompt, model, thinking) {
  const cli = resolveGraftCommand();
  const child = spawn(
    process.execPath,
    [cli, "run", prompt, "--model", model, "--thinking", thinking, "--timeout", "3", "--json"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  let chatId;
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });
  const chatIdPromise = new Promise((resolveId) => {
    const timer = setTimeout(() => resolveId(undefined), 30_000);
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      const match = /started\s+([A-Za-z0-9_-]+)/.exec(text);
      if (match && !chatId) {
        chatId = match[1];
        clearTimeout(timer);
        resolveId(chatId);
      }
    });
  });
  return { child, chatIdPromise, getOutput: () => ({ stdout, stderr }) };
}

async function testStopAndFollowUp(model, thinking, shotsDir) {
  const prompt =
    "Open https://openlibrary.org, click through 3 different subjects, and summarize each page in detail.";
  const proc = startStreamedGraftRun(prompt, model, thinking);
  const chatId = await proc.chatIdPromise;
  if (!chatId) {
    proc.child.kill("SIGTERM");
    return { ok: false, error: "Never observed started chatId for stop test" };
  }
  await delay(2500);
  const midShot = await captureMacScreen(join(shotsDir, "cursor-box-running.png"));
  const stopRes = await runGraft(["stop", chatId], { timeoutMs: 20_000 });
  await new Promise((done) => {
    const timer = setTimeout(() => {
      proc.child.kill("SIGTERM");
      done();
    }, 15_000);
    proc.child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
  const followUpRes = await runGraft(
    ["send", chatId, "Reply with ONLY the exact word: RECOVERED", "--wait", "--timeout", "2"],
    { timeoutMs: 130_000 },
  );
  const traceRes = await runGraft(["trace", chatId, "--json"], { timeoutMs: 20_000 });
  const traceJson = parseTrailingJson(traceRes.stdout);
  const answer = String(traceJson?.answer ?? "");
  return {
    ok: stopRes.code === 0 && followUpRes.code === 0 && /RECOVERED/i.test(answer),
    chatId,
    midShot,
    stopCode: stopRes.code,
    followUpCode: followUpRes.code,
    answer: answer.slice(0, 200),
    chatResult: traceJson ? { ...traceJson, model } : undefined,
  };
}

async function captureUiScreenshots(cdpPort, shotsDir) {
  await runGraft(
    [
      "repl",
      "--session",
      "mac-soak-ui",
      "--timeout",
      "30",
      'const p = await browser.openTab("https://example.com"); await p.waitForLoad(); return await p.title();',
    ],
    { timeoutMs: 35_000 },
  );
  const summon = await summonCursorBoxMac();
  await delay(1500);
  const cursorShot = await captureMacScreen(join(shotsDir, "cursor-box.png"));
  const extId = await readExtensionId(cdpPort);
  const panelUrl = `chrome-extension://${extId}/sidepanel.html`;
  await runGraft(
    [
      "repl",
      "--session",
      "mac-soak-ui",
      "--timeout",
      "30",
      `await browser.keepPage(${JSON.stringify(panelUrl)}, { foreground: true }); return "panel";`,
    ],
    { timeoutMs: 35_000 },
  );
  await delay(1500);
  const panelShot = await captureMacScreen(join(shotsDir, "side-panel.png"));
  const panelCdp = await captureCdpPage(
    cdpPort,
    "sidepanel.html",
    join(shotsDir, "side-panel-cdp.png"),
  );
  return { summon, screenshots: [cursorShot, panelShot, panelCdp] };
}

async function closeUiTabs() {
  await runGraft(
    [
      "repl",
      "--session",
      "mac-soak-ui",
      "--timeout",
      "20",
      'for (const t of await browser.tabs()) if ((t.url || "").includes("example.com")) await browser.closeTab(t.target.tabId).catch(() => {}); return "closed";',
    ],
    { timeoutMs: 25_000 },
  );
}

export async function runUiPhase(ctx) {
  const shotsDir = join(ctx.outDir, "screenshots");
  await mkdir(shotsDir, { recursive: true });
  const uiCapture = await captureUiScreenshots(ctx.cdpPort, shotsDir);
  const liveTask = await runLiveTask(ctx.model, ctx.thinking);
  const stopRecovery = await testStopAndFollowUp(ctx.model, ctx.thinking, shotsDir);
  await closeUiTabs();
  return {
    ok: liveTask.ok && stopRecovery.ok,
    summon: uiCapture.summon,
    screenshots: [...uiCapture.screenshots, stopRecovery.midShot].filter(Boolean),
    liveTask: {
      ok: liveTask.ok,
      chatId: liveTask.chatResult?.chatId,
      answer: liveTask.chatResult?.answer,
    },
    stopRecovery: {
      ok: stopRecovery.ok,
      chatId: stopRecovery.chatId,
      answer: stopRecovery.answer,
    },
    chatResults: [liveTask.chatResult, stopRecovery.chatResult].filter(Boolean),
  };
}
