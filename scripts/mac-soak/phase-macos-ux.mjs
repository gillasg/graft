import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { delay, parseTrailingJson, runGraftCell } from "./cli-exec.mjs";
import {
  chatIdsOf,
  listChats,
  readAnswer,
  resetUxTabs,
  sendBoxText,
  startBoxChat,
  waitAnswerChanged,
  waitChatRunning,
  waitChatSettled,
  waitNewChatAnswer,
} from "./chat-probe.mjs";
import { runLaunchAgentRecovery, runMultiWindowAudit } from "./macos-windows.mjs";
import { clickOrbControl } from "./orb-controls.mjs";
import {
  activateChrome,
  captureProof,
  focusPage,
  pressKey,
  probeMacAutomation,
  probeOrb,
  readOrbFrameText,
  waitForOrb,
  waitForOrbFrameText,
} from "./orb-probe.mjs";
import { runSidePanelAudit } from "./side-panel-audit.mjs";
import { closeTabsAdded, listTabCount } from "./graft-tabs.mjs";

// The macOS UX and resilience phase. It uses the cursor box like a person would: a real reading
// task with a refinement, a tab switch and Stop in the middle of a run, then the side panel, a
// second real Chrome window and an unexpected daemon death. Every state leaves Retina evidence.

export const UX_SITE = "https://en.wikipedia.org/wiki/Apollo_11";
export const UX_HOST = "en.wikipedia.org";
export const UX_SESSION = "mac-soak-macos-ux";
export const MIDRUN_TAB_SITE = "https://github.com/trending";
export const UX_LONG_TASK =
  "Open https://openlibrary.org/search?q=dune in a new tab and summarize the first five results with their authors and years.";
export const MULTI_STEP_PROMPT =
  "Read this Apollo 11 article and summarize the crew and the landing sequence in three sentences.";
export const FOLLOW_UP_PROMPT =
  "Now answer in one line: the exact Moon landing date and the first person to step onto the Moon.";
export const RECOVERY_PROMPT = "Reply with ONLY the exact word: RECOVERED";

export const UX_SHOTS = [
  "ux-multistep-running",
  "ux-multistep-answer",
  "ux-midrun-tabswitch",
  "ux-stop-recovered",
  "sp-collapsed",
  "sp-expanded",
  "sp-controls",
  "sp-narrow",
  "sp-wide",
  "macos-multiwindow",
  "macos-launchagent-recovery",
];

export function uxPlan() {
  return UX_SHOTS.map((name) => ({ name, file: `${name}.png` }));
}

/** Per-area verdicts, so the report names exactly which macOS surface failed. */
export function uxChecks(parts) {
  return {
    multiStep: Boolean(parts.multiStep?.ok),
    midStream: Boolean(parts.midStream?.ok),
    sidePanel: Boolean(parts.sidePanel?.ok),
    multiWindow: Boolean(parts.multiWindow?.ok),
    launchAgent: Boolean(parts.launchAgent?.ok),
  };
}

async function openUxPage() {
  const code = [
    `const page = await browser.openTab(${JSON.stringify(UX_SITE)}, { foreground: true });`,
    "await page.waitForLoad({ timeout: 20000 }).catch(() => undefined);",
    'await page.cdp("Page.bringToFront").catch(() => undefined);',
    "await page.waitForTimeout(1000);",
    "return JSON.stringify({ tabId: page.id, title: await page.title().catch(() => '') });",
  ].join("\n");
  const res = await runGraftCell(code, {
    session: UX_SESSION,
    timeoutSec: 40,
    timeoutMs: 45_000,
  });
  return { ok: res.code === 0, detail: parseTrailingJson(res.stdout) };
}

async function firstTurn(ctx) {
  const started = await startBoxChat(ctx, UX_HOST, MULTI_STEP_PROMPT);
  const running = await waitForOrb(ctx.cdpPort, UX_HOST, (orb) => orb.run === true, 30_000);
  const runningShot = await captureProof(ctx, "ux-multistep-running", UX_HOST);
  let answer = "";
  let settled;
  if (started.chatId) {
    await waitChatRunning(started.chatId, 30_000);
    settled = await waitChatSettled(started.chatId, 180_000);
    answer = await readAnswer(started.chatId);
  }
  const answerShot = await captureProof(ctx, "ux-multistep-answer", UX_HOST);
  return {
    started,
    running: Boolean(running),
    settled: Boolean(settled),
    answer,
    shots: [runningShot.name, answerShot.name].filter(Boolean),
  };
}

async function followUpTurn(ctx, chatId, beforeAnswer) {
  const known = chatIdsOf(await listChats());
  await sendBoxText(ctx, UX_HOST, FOLLOW_UP_PROMPT);
  const same = await waitAnswerChanged(chatId, beforeAnswer, 120_000);
  const fresh = same ? undefined : await waitNewChatAnswer(known, 60_000);
  const answer = same?.answer ?? fresh?.answer ?? "";
  return {
    ok: answer.length > 0 && answer !== beforeAnswer,
    usedNewChat: Boolean(fresh) && !same,
    answerChars: answer.length,
  };
}

async function runMultiStepWorkflow(ctx) {
  const page = await openUxPage();
  const turn = await firstTurn(ctx);
  const followUp = turn.started.chatId
    ? await followUpTurn(ctx, turn.started.chatId, turn.answer)
    : { ok: false, usedNewChat: false };
  const ok =
    page.ok &&
    Boolean(turn.started.chatId) &&
    turn.running &&
    turn.settled &&
    followUp.ok &&
    !followUp.usedNewChat;
  return {
    ok,
    page: page.detail,
    chatId: turn.started.chatId ?? null,
    runningSeen: turn.running,
    answerChars: turn.answer.length,
    followUp,
    shots: turn.shots,
  };
}

async function beginLongRun(ctx) {
  const known = chatIdsOf(await listChats());
  const started = await startBoxChat(ctx, UX_HOST, UX_LONG_TASK);
  const running = await waitForOrb(ctx.cdpPort, UX_HOST, (orb) => orb.run === true, 30_000);
  return { chatId: started.chatId, running: Boolean(running), known };
}

async function tabSwitchMidRun(ctx) {
  const other = await openUxPageTab(MIDRUN_TAB_SITE);
  await delay(1500);
  await focusPage(ctx.cdpPort, UX_HOST);
  await delay(800);
  const shot = await captureProof(ctx, "ux-midrun-tabswitch", UX_HOST);
  const orb = await probeOrb(ctx.cdpPort, UX_HOST);
  return {
    other,
    tabOpened: Boolean(other?.tabId),
    orbRunning: Boolean(orb?.run),
    orbOpen: Boolean(orb?.open),
    shots: [shot.name].filter(Boolean),
  };
}

async function openUxPageTab(url) {
  const code = [
    `const page = await browser.openTab(${JSON.stringify(url)}, { foreground: true });`,
    "await page.waitForLoad({ timeout: 20000 }).catch(() => undefined);",
    'await page.cdp("Page.bringToFront").catch(() => undefined);',
    "return JSON.stringify({ tabId: page.id });",
  ].join("\n");
  const res = await runGraftCell(code, {
    session: UX_SESSION,
    timeoutSec: 40,
    timeoutMs: 45_000,
  });
  return parseTrailingJson(res.stdout) ?? null;
}

async function stopStream(ctx) {
  const control = await clickOrbControl(ctx.cdpPort, "stop");
  if (!control.clicked) {
    await focusPage(ctx.cdpPort, UX_HOST);
    await activateChrome(ctx.chromePath);
    await pressKey(53);
  }
  const stopped = await waitForOrb(ctx.cdpPort, UX_HOST, (orb) => orb.run === false, 20_000);
  const label = await waitForOrbFrameText(ctx.cdpPort, /stopped/i, 8000).catch(() => "");
  const finalLabel = label || (await readOrbFrameText(ctx.cdpPort).catch(() => ""));
  return {
    clicked: Boolean(control.clicked),
    escaped: !control.clicked,
    stopped: Boolean(stopped),
    stoppedLabel: /stopped/i.test(finalLabel),
  };
}

async function recoverAfterStop(ctx, chatId, known) {
  const before = chatId ? await readAnswer(chatId).catch(() => "") : "";
  await sendBoxText(ctx, UX_HOST, RECOVERY_PROMPT);
  const same = chatId ? await waitAnswerChanged(chatId, before, 120_000) : undefined;
  const fresh = same ? undefined : await waitNewChatAnswer(known, 60_000);
  const answer = same?.answer ?? fresh?.answer ?? "";
  const shot = await captureProof(ctx, "ux-stop-recovered", UX_HOST);
  return {
    ok: answer.length > 0,
    recoveredWord: /RECOVERED/i.test(answer),
    usedNewChat: Boolean(fresh) && !same,
    answerChars: answer.length,
    shots: [shot.name].filter(Boolean),
  };
}

async function runMidStream(ctx) {
  const started = await beginLongRun(ctx);
  if (!started.chatId) {
    return { ok: false, error: "long task never created a chat", shots: [] };
  }
  const switched = await tabSwitchMidRun(ctx);
  const stop = await stopStream(ctx);
  const settled = await waitChatSettled(started.chatId, 90_000);
  const recovered = await recoverAfterStop(ctx, started.chatId, started.known);
  return {
    ok:
      started.running &&
      switched.tabOpened &&
      switched.orbRunning &&
      stop.stopped &&
      Boolean(settled) &&
      recovered.ok,
    chatId: started.chatId,
    longRunSeen: started.running,
    tabSwitch: switched,
    stop,
    settled: Boolean(settled),
    recovered,
    shots: [...switched.shots, ...recovered.shots],
  };
}

export async function runMacosUxPhase(ctx = {}) {
  if (ctx.dryRun === true) {
    return {
      ok: true,
      skipped: true,
      reason: "dry-run",
      shots: UX_SHOTS.map((name) => `${name}.png`),
    };
  }
  if (process.platform !== "darwin") {
    return { ok: false, skipped: true, reason: "not-macos", shots: [] };
  }
  await mkdir(join(ctx.outDir, "screenshots"), { recursive: true });
  const automation = await probeMacAutomation();
  if (!automation.ok) {
    return {
      ok: false,
      skipped: true,
      reason: `macOS automation is unavailable: ${automation.error}`,
      shots: [],
    };
  }
  const baseline = await listTabCount();
  try {
    const multiStep = await runMultiStepWorkflow(ctx);
    const midStream = await runMidStream(ctx);
    const sidePanel = await runSidePanelAudit(ctx);
    const multiWindow = await runMultiWindowAudit(ctx, UX_HOST);
    const launchAgent = await runLaunchAgentRecovery(ctx);
    const checks = uxChecks({ multiStep, midStream, sidePanel, multiWindow, launchAgent });
    return {
      ok: Object.values(checks).every(Boolean),
      checks,
      multiStep,
      midStream,
      sidePanel,
      multiWindow,
      launchAgent,
      shots: [
        ...(multiStep.shots ?? []),
        ...(midStream.shots ?? []),
        ...(sidePanel.shots ?? []),
        ...(multiWindow.shots ?? []),
        ...(launchAgent.shots ?? []),
      ].filter(Boolean),
      chatResults: [],
    };
  } finally {
    await closeTabsAdded(baseline, UX_SESSION).catch(() => ({ closed: 0 }));
    await resetUxTabs().catch(() => false);
  }
}
