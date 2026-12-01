import { delay, parseTrailingJson, runGraft, runGraftCell } from "./cli-exec.mjs";
import {
  activateChrome,
  focusPage,
  pressKey,
  pressSummonShortcut,
  probeOrb,
  typeText,
  waitForOrb,
} from "./orb-probe.mjs";

// Chat-level probes for the macOS UX phase: the daemon is the source of truth for whether a run
// started, settled or wedged, and the Cursor Box is driven with real keystrokes.

export async function listChats() {
  const res = await runGraft(["chats", "--limit", "60", "--json"], { timeoutMs: 20_000 });
  const parsed = parseTrailingJson(res.stdout);
  return Array.isArray(parsed) ? parsed : [];
}

export function chatIdsOf(chats) {
  return new Set((Array.isArray(chats) ? chats : []).map((chat) => chat.chatId));
}

/** The first chat a probe saw that was not in the snapshot taken before it submitted. */
export function newChatSince(chats, before) {
  const known = before instanceof Set ? before : chatIdsOf(before);
  return (Array.isArray(chats) ? chats : []).find((chat) => !known.has(chat.chatId));
}

export async function waitForChat(predicate, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = (await listChats().catch(() => [])).find(predicate);
    if (hit) return hit;
    await delay(2000);
  }
  return undefined;
}

export async function waitChatSettled(chatId, timeoutMs = 240_000) {
  return waitForChat(
    (chat) => chat.chatId === chatId && chat.status !== "running" && chat.status !== "waiting",
    timeoutMs,
  );
}

export async function waitChatRunning(chatId, timeoutMs = 60_000) {
  return waitForChat(
    (chat) => chat.chatId === chatId && (chat.status === "running" || chat.status === "waiting"),
    timeoutMs,
  );
}

/** Waits for the same chat's answer to change and settle: a follow-up turn really ran. */
export async function waitAnswerChanged(chatId, before, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chat = (await listChats().catch(() => [])).find((item) => item.chatId === chatId);
    if (chat && chat.status !== "running" && chat.status !== "waiting") {
      const answer = await readAnswer(chatId);
      if (answer && answer !== before) return { chat, answer };
    }
    await delay(2000);
  }
  return undefined;
}

/** Waits for a brand-new chat (the box may open one instead of replying) to answer. */
export async function waitNewChatAnswer(before, timeoutMs = 180_000) {
  const chat = await waitForChat((item) => !before.has(item.chatId), 90_000);
  if (!chat) return undefined;
  return waitAnswerChanged(chat.chatId, "", timeoutMs);
}

export async function readAnswer(chatId) {
  const res = await runGraft(["result", chatId], { timeoutMs: 20_000 });
  return res.stdout.trim();
}

export async function ensureBoxOpen(ctx, host) {
  const current = await probeOrb(ctx.cdpPort, host);
  if (current?.open) return current;
  await pressSummonShortcut(ctx.chromePath);
  return waitForOrb(ctx.cdpPort, host, (orb) => orb.open === true, 25_000);
}

export async function submitInBox(ctx, host, text, ws) {
  await focusPage(ctx.cdpPort, host, ws);
  await activateChrome(ctx.chromePath);
  await typeText(text);
  await delay(300);
  await pressKey(36);
}

export async function startBoxChat(ctx, host, text) {
  const before = chatIdsOf(await listChats());
  const opened = await ensureBoxOpen(ctx, host);
  await submitInBox(ctx, host, text, opened?.ws);
  const chat = await waitForChat((item) => !before.has(item.chatId), 90_000);
  return { opened: Boolean(opened?.open), chat, chatId: chat?.chatId };
}

/** Types and sends without awaiting a new chat: the caller watches the same chat's next turn. */
export async function sendBoxText(ctx, host, text) {
  const opened = await ensureBoxOpen(ctx, host);
  await submitInBox(ctx, host, text, opened?.ws);
  return { opened: Boolean(opened?.open), ws: opened?.ws };
}

export async function resetUxTabs() {
  const res = await runGraftCell('await browser.reset(); return "reset";', {
    session: "mac-soak-macos-ux",
    timeoutSec: 30,
    timeoutMs: 35_000,
  });
  return res.code === 0;
}
