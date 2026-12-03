import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { delay, execAsync, parseTrailingJson, runGraft, runGraftCell } from "./cli-exec.mjs";
import {
  activateChrome,
  captureProof,
  clickOrbBar,
  clickPage,
  focusPage,
  focusOrbField,
  pressKey,
  pressSummonShortcut,
  probeMacAutomation,
  probeOrb,
  readOrbFrameText,
  setOrbField,
  typeText,
  waitForOrb,
  waitForOrbField,
  waitForOrbFrameText,
} from "./orb-probe.mjs";
import { chatStates, startedSince } from "./chat-probe.mjs";
import { closeTabsAdded, listTabCount } from "./graft-tabs.mjs";

const PAGE_URL = "https://news.ycombinator.com";
const PAGE_URL_HOST = "news.ycombinator.com";
const HALT_TASK =
  "Open https://openlibrary.org/search?q=dune and summarize the first five results with their authors and years.";

const WIDE_TABLE = `<table id="soak-wide"><thead><tr>
<th>Operation identifier</th><th>Owner of the operation</th><th>Release window</th><th>Status note</th><th>Region</th></tr></thead>
<tbody><tr><td>search.json</td><td>Open Library</td><td>Q1 2026</td><td>Stable</td><td>Global</td></tr>
<tr><td>subjects.json</td><td>Open Library</td><td>Q2 2026</td><td>Deprecated</td><td>Global</td></tr></tbody></table>`;

async function listChats() {
  const res = await runGraft(["chats", "--limit", "60", "--json"], { timeoutMs: 20_000 });
  const parsed = parseTrailingJson(res.stdout);
  return Array.isArray(parsed) ? parsed : [];
}

async function openSoakPage() {
  const code = [
    `const tab = await browser.openTab(${JSON.stringify(PAGE_URL)}, { foreground: true });`,
    "await tab.waitForLoad();",
    'await tab.cdp("Page.bringToFront");',
    `await tab.evaluate((html) => { const host = document.createElement("div"); host.id = "soak-table-host"; host.innerHTML = html; document.body.append(host); }, ${JSON.stringify(WIDE_TABLE)});`,
    "return JSON.stringify({ title: await tab.title(), url: tab.url });",
  ].join("\n");
  const res = await runGraft(["repl", "-", "--session", "mac-soak-ui", "--timeout", "45"], {
    input: code,
    timeoutMs: 50_000,
  });
  return { ok: res.code === 0, detail: parseTrailingJson(res.stdout) };
}

async function ensureBoxOpen(ctx, state) {
  if (state?.open) return state;
  await pressSummonShortcut(ctx.chromePath);
  const opened = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.open === true, 25_000);
  // The frame fades in over ~220 ms; a capture taken the instant data-open flips shows an empty
  // page. Let the one box paint before anything reads or captures it.
  if (opened) await delay(350);
  return opened;
}

/** The caret goes in the box's own composer; typing that lands in the page starts no chat. */
async function submitInBox(ctx, text, ws) {
  const probe = text.slice(0, 20);
  await focusPage(ctx.cdpPort, PAGE_URL_HOST, ws);
  await activateChrome(ctx.chromePath);
  await focusOrbField(ctx.cdpPort);
  await delay(150);
  await typeText(text);
  // Read the field back: a keystroke the box never received is the difference between a slow
  // answer and no chat at all, and it must not be blamed on the model.
  const typed = await waitForOrbField(ctx.cdpPort, (field) => field.value.includes(probe), 4000);
  if (!typed) {
    await focusOrbField(ctx.cdpPort);
    await delay(200);
    await typeText(text);
  }
  const field = await waitForOrbField(ctx.cdpPort, (item) => item.value.includes(probe), 3000);
  await delay(150);
  await pressKey(36);
  return { typedInto: field?.value ?? "", typed: Boolean(field) };
}

async function waitForChat(ctx, predicate, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chats = await listChats().catch(() => []);
    const hit = chats.find(predicate);
    if (hit) return hit;
    await delay(2000);
  }
  return undefined;
}

async function waitChatSettled(ctx, chatId, timeoutMs = 240_000) {
  return waitForChat(
    ctx,
    (chat) => chat.chatId === chatId && chat.status !== "running" && chat.status !== "waiting",
    timeoutMs,
  );
}

async function readAnswer(chatId) {
  const res = await runGraft(["result", chatId], { timeoutMs: 20_000 });
  return res.stdout.trim();
}

async function startBoxChat(ctx, text) {
  const before = chatStates(await listChats());
  const opened = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  if (!opened?.open) return { opened: false, chat: undefined, reason: "box never opened" };
  const sent = await submitInBox(ctx, text, opened?.ws);
  const chat = await waitForChat(ctx, (item) => Boolean(startedSince([item], before)), 90_000);
  if (chat) return { opened: true, typed: sent.typed, chat, continued: before.has(chat.chatId) };
  // The box says why a send failed (a notice, an error line): carry it into the report instead
  // of leaving "no chat" to be diagnosed from a screenshot.
  const visible = (await readOrbFrameText(ctx.cdpPort).catch(() => "")).slice(-300);
  return {
    opened: true,
    typed: sent.typed,
    typedInto: sent.typedInto.slice(0, 120),
    visible,
    chat: undefined,
    reason: sent.typed ? "chat never created" : "keystrokes never reached the box",
  };
}

async function replyInChat(ctx, chatId, text) {
  const sent = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  await submitInBox(ctx, text, sent?.ws);
  const settled = await waitChatSettled(ctx, chatId, 180_000);
  const answer = await readAnswer(chatId);
  return { ok: Boolean(sent?.open) && Boolean(settled), answer: answer.slice(0, 400) };
}

async function conversationTurns(ctx, chatId) {
  const reply = await replyInChat(ctx, chatId, "Reply with ONLY the exact word: SECOND-TURN");
  const wideTable = await replyInChat(
    ctx,
    chatId,
    "Read the table on this page and show it as a markdown table with every column.",
  );
  return { reply, wideTable };
}

/** The old clipboard route, kept as a fallback when the box's frame is not a CDP target. */
async function clipboardOfField() {
  const copied = await runAppleScriptSafe([
    'tell application "System Events"',
    '  keystroke "a" using command down',
    '  keystroke "c" using command down',
    "end tell",
  ]);
  const clip = await execAsync("pbpaste", [], { timeoutMs: 10_000 });
  return copied.code === 0 ? clip.stdout : "";
}

async function draftRetention(ctx) {
  const markerA = `DRAFT_A_${Date.now()}`;
  const markerB = `DRAFT_B_${Date.now()}`;
  const opened = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  await focusPage(ctx.cdpPort, PAGE_URL_HOST, opened?.ws);
  await activateChrome(ctx.chromePath);
  await focusOrbField(ctx.cdpPort);
  await delay(150);
  await typeText(markerA);
  const typedA = await waitForOrbField(ctx.cdpPort, (field) => field.value.includes(markerA), 5000);
  await pressKey(53);
  await delay(700);
  const tucked = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.open === false, 8000);
  const tuckedShot = await captureProof(ctx, "cursor-box-tucked", PAGE_URL_HOST);
  const reopened = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  await focusPage(ctx.cdpPort, PAGE_URL_HOST, reopened?.ws);
  await activateChrome(ctx.chromePath);
  // The caret goes back into the box before typing: after a tuck it can sit on the page, and the
  // keystrokes then never reach the draft at all.
  const focused = await focusOrbField(ctx.cdpPort);
  await delay(150);
  await typeText(markerB);
  const field = await waitForOrbField(
    ctx.cdpPort,
    (item) => item.value.includes(markerB) || item.value.includes(markerA),
    5000,
  );
  // Read the field frame first: the clipboard needed the right app and the right caret, and a
  // kept draft was reported lost whenever either slipped.
  const clip = field === undefined ? await clipboardOfField() : "";
  const value = field?.value ?? clip;
  const kept = value.includes(markerA) && value.includes(markerB);
  await setOrbField(ctx.cdpPort, "");
  await pressKey(53);
  return {
    ok: Boolean(tucked) && Boolean(reopened?.open) && kept,
    tucked: Boolean(tucked),
    reopened: Boolean(reopened?.open),
    draftKept: kept,
    typedFirst: Boolean(typedA),
    fieldFocused: Boolean(focused),
    draftSource: field === undefined ? "clipboard" : "frame",
    draftValue: value.slice(0, 200),
    shots: [tuckedShot.name],
  };
}

function runAppleScriptSafe(lines) {
  return execAsync("osascript", ["-e", lines.join("\n")], { timeoutMs: 15_000 });
}

async function clickOutsideTucks(ctx) {
  const opened = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  await clickPage(ctx.cdpPort, PAGE_URL_HOST, 6, 6, opened?.ws);
  await delay(500);
  const tucked = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.open === false, 8000);
  const shot = await captureProof(ctx, "cursor-box-click-outside", PAGE_URL_HOST);
  return { ok: Boolean(tucked), tucked: Boolean(tucked), shot: shot.name };
}

async function pillReopenWhileRunning(ctx) {
  const started = await startBoxChat(ctx, HALT_TASK);
  if (!started.chat)
    return {
      ok: false,
      error: "Long task never created a chat",
      reason: started.reason,
      boxOpened: started.opened,
      typed: started.typed,
      typedInto: started.typedInto,
      visible: started.visible,
    };
  const running = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.run === true, 30_000);
  await clickPage(ctx.cdpPort, PAGE_URL_HOST, 6, 6, running?.ws);
  await delay(600);
  const folded = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.open === false, 8000);
  const foldedShot = await captureProof(ctx, "cursor-box-working-bar", PAGE_URL_HOST, running?.ws);
  // The bar is inside the box's frame, so a parent-page point scan can land on the frame's
  // transparent padding. Click the bar itself, the way a person clicks the visible pill.
  const clicked = folded ? await clickOrbBar(ctx.cdpPort) : false;
  const reopened = clicked
    ? await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.open === true, 12_000)
    : undefined;
  const transcriptText = reopened
    ? (await readOrbFrameText(ctx.cdpPort).catch(() => "")).slice(0, 400)
    : "";
  const openShot = await captureProof(
    ctx,
    "cursor-box-transcript-reopen",
    PAGE_URL_HOST,
    folded?.ws,
  );
  return {
    ok: Boolean(running) && Boolean(folded) && Boolean(reopened),
    chatId: started.chat.chatId,
    runningSeen: Boolean(running),
    foldedSeen: Boolean(folded),
    clicked: Boolean(clicked),
    reopened: Boolean(reopened),
    transcriptText: transcriptText || undefined,
    shots: [foldedShot.name, openShot.name],
  };
}

async function stopAndRecover(ctx, chatId) {
  await focusPage(ctx.cdpPort, PAGE_URL_HOST);
  await activateChrome(ctx.chromePath);
  await pressKey(53);
  const stopped = await waitForOrb(ctx.cdpPort, PAGE_URL_HOST, (orb) => orb.run === false, 20_000);
  const frameText = await waitForOrbFrameText(ctx.cdpPort, /stopped/i, 8000).catch(() => "");
  const label = frameText || (await readOrbFrameText(ctx.cdpPort).catch(() => ""));
  const stoppedShot = await captureProof(ctx, "cursor-box-stopped", PAGE_URL_HOST);
  const settled = await waitChatSettled(ctx, chatId, 120_000);
  const recovery = await startBoxChat(ctx, "Reply with ONLY the exact word: RECOVERED");
  let recovered = false;
  if (recovery.chat) {
    await waitChatSettled(ctx, recovery.chat.chatId, 180_000);
    recovered = /RECOVERED/i.test(await readAnswer(recovery.chat.chatId));
  }
  const recoveryShot = await captureProof(ctx, "cursor-box-stop-recovery", PAGE_URL_HOST);
  return {
    ok: Boolean(stopped) && Boolean(settled) && recovered,
    stoppedSeen: Boolean(stopped),
    stoppedLabel: /stopped/i.test(label),
    recovered,
    shots: [stoppedShot.name, recoveryShot.name],
  };
}

async function extensionHost() {
  const res = await runGraft(["tabs", "--json"], { timeoutMs: 20_000 });
  const tabs = parseTrailingJson(res.stdout) ?? [];
  const tab = tabs.find((item) => String(item.url ?? "").startsWith("chrome-extension://"));
  if (!tab?.url) return null;
  try {
    return new URL(tab.url).host;
  } catch {
    return null;
  }
}

async function sidePanelSync(ctx, chatId) {
  const chatTab = await runGraft(["open", chatId], { timeoutMs: 40_000 });
  const host = await extensionHost();
  let panelOpened = false;
  if (host) {
    const panelUrl = `chrome-extension://${host}/sidepanel.html`;
    const opened = await runGraft(["repl", "-", "--session", "mac-soak-ui", "--timeout", "30"], {
      input: `await browser.keepPage(${JSON.stringify(panelUrl)}, { foreground: true }); return "panel";`,
      timeoutMs: 35_000,
    });
    panelOpened = opened.code === 0;
  }
  await delay(1500);
  const panelShot = await captureProof(ctx, "side-panel-synced", "sidepanel.html");
  return {
    ok: chatTab.code === 0 && panelOpened,
    extensionHost: host,
    panelOpened,
    shots: [panelShot.name],
  };
}

async function handoffWaitingOnYou(ctx) {
  const start = await runGraft(["repl", "-", "--session", "mac-soak-ui", "--timeout", "30"], {
    input: [
      `const tab = await browser.openTab(${JSON.stringify(PAGE_URL)}, { foreground: true });`,
      "await tab.waitForLoad();",
      'await tab.cdp("Page.bringToFront");',
      'globalThis.__soakHandoff = await bu.handoff("Mac soak hand-off test", { start: true });',
      'return "started";',
    ].join("\n"),
    timeoutMs: 35_000,
  });
  // The box asks in its own frame while the overlay is mounted, so the page's card (data-handoff)
  // is only one of the two ways a hand-off shows; `data-ask` covers both.
  const card = await waitForOrb(
    ctx.cdpPort,
    PAGE_URL_HOST,
    (orb) => orb.ask === true || orb.handoff === true,
    20_000,
  );
  const shot = await captureProof(ctx, "handoff-waiting-on-you", PAGE_URL_HOST, card?.ws);
  const frameText = (await readOrbFrameText(ctx.cdpPort).catch(() => "")).slice(-300);
  await runGraft(["repl", "-", "--session", "mac-soak-ui", "--timeout", "20"], {
    input: 'await globalThis.__soakHandoff?.cancel?.(); return "cancelled";',
    timeoutMs: 25_000,
  }).catch(() => undefined);
  return {
    ok: start.code === 0 && Boolean(card),
    handoffCard: Boolean(card),
    askInBox: Boolean(card?.ask) && !card?.handoff,
    pageCard: Boolean(card?.handoff),
    shot: shot.name,
    startExit: start.code,
    frameText: frameText || undefined,
  };
}

async function exerciseBox(ctx) {
  const page = await openSoakPage();
  const opened = await ensureBoxOpen(ctx, await probeOrb(ctx.cdpPort, PAGE_URL_HOST));
  const openShot = await captureProof(ctx, "cursor-box-open", PAGE_URL_HOST);
  const first = await startBoxChat(ctx, "Reply with ONLY the exact word: PONG");
  const runningShot = await captureProof(ctx, "cursor-box-running", PAGE_URL_HOST);
  let firstAnswer = "";
  if (first.chat) {
    await waitChatSettled(ctx, first.chat.chatId, 180_000);
    firstAnswer = await readAnswer(first.chat.chatId);
  }
  const answerShot = await captureProof(ctx, "cursor-box-answer", PAGE_URL_HOST);
  const turns = first.chat
    ? await conversationTurns(ctx, first.chat.chatId)
    : { reply: { ok: false }, wideTable: { ok: false } };
  const wideShot = await captureProof(ctx, "cursor-box-wide-table", PAGE_URL_HOST);
  return {
    page,
    boxOpened: Boolean(opened?.open),
    openShot,
    first,
    runningShot,
    answerShot,
    firstAnswer,
    turns,
    wideShot,
  };
}

function boxChecks(box, draft, outside, pill, stop, panel, handoff) {
  return [
    box.page.ok,
    box.boxOpened,
    Boolean(box.first.chat),
    /PONG/i.test(box.firstAnswer),
    box.turns.reply.ok,
    box.turns.wideTable.ok,
    draft.ok,
    outside.ok,
    pill.ok,
    stop.ok,
    panel.ok,
    handoff.ok,
  ];
}

/** The box phase opens its own tabs; the hygiene phase must not count them as leaks. */
async function resetUiTabs() {
  const res = await runGraftCell('await browser.reset(); return "reset";', {
    session: "mac-soak-ui",
    timeoutSec: 30,
    timeoutMs: 35_000,
  });
  return res.code === 0;
}

export async function runUiPhase(ctx) {
  await mkdir(join(ctx.outDir, "screenshots"), { recursive: true });
  // Keyboard-driven checks need System Events; without the grant every step would time out
  // silently for minutes, so say so at once instead.
  const automation = await probeMacAutomation();
  if (!automation.ok) {
    return {
      ok: false,
      skipped: true,
      reason: `macOS automation is unavailable, so the cursor box cannot be driven: ${automation.error}`,
    };
  }
  const baseline = await listTabCount();
  try {
    const box = await exerciseBox(ctx);
    const draft = await draftRetention(ctx);
    const outside = await clickOutsideTucks(ctx);
    const pill = await pillReopenWhileRunning(ctx);
    const stop = pill.chatId ? await stopAndRecover(ctx, pill.chatId) : { ok: false };
    const panel = box.first.chat ? await sidePanelSync(ctx, box.first.chat.chatId) : { ok: false };
    const handoff = await handoffWaitingOnYou(ctx);
    return {
      ok: boxChecks(box, draft, outside, pill, stop, panel, handoff).every(Boolean),
      page: box.page,
      boxOpened: box.boxOpened,
      firstAnswer: box.firstAnswer.slice(0, 200),
      shots: [
        box.openShot.name,
        box.runningShot.name,
        box.answerShot.name,
        box.wideShot.name,
        ...(draft.shots ?? []),
        outside.shot,
        ...(pill.shots ?? []),
        ...(stop.shots ?? []),
        ...(panel.shots ?? []),
        handoff.shot,
      ].filter(Boolean),
      ...box.turns,
      draft,
      clickOutside: outside,
      pill,
      stop,
      sidePanel: panel,
      handoff,
    };
  } finally {
    // A long chat task opens its own tab; `browser.reset()` only owns this session's tabs, so
    // close anything the phase added on top of its baseline too.
    await closeTabsAdded(baseline, "mac-soak-ui").catch(() => ({ closed: 0 }));
    await resetUiTabs().catch(() => false);
  }
}
