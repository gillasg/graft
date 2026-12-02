import { delay, parseTrailingJson, runGraft, runGraftCell } from "./cli-exec.mjs";
import {
  activateChrome,
  focusOrbField,
  focusPage,
  pressKey,
  pressSummonShortcut,
  probeOrb,
  typeText,
  waitForOrb,
  waitForOrbField,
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

/** What each chat looked like before a send: a continued chat must show a newer run. */
export function chatStates(chats) {
  return new Map(
    (Array.isArray(chats) ? chats : []).map((chat) => [chat.chatId, String(chat.updatedAt ?? "")]),
  );
}

/**
 * The chat a send started: a brand-new chat, or the box's own chat with a new turn. The Cursor
 * Box keeps one chat per tab, so a second task on the same page continues that chat instead of
 * opening another; treating "no new id" as "no chat" was a false harness failure.
 */
export function startedSince(chats, before) {
  return (Array.isArray(chats) ? chats : []).find(
    (chat) =>
      !before.has(chat.chatId) ||
      String(chat.updatedAt ?? "") !== before.get(chat.chatId) ||
      chat.status === "running" ||
      chat.status === "waiting",
  );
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

/**
 * Real keystrokes, but the caret goes into the box's own composer first and the field is read
 * back: typing that lands on the page starts no chat and used to look like a product hang.
 */
export async function submitInBox(ctx, host, text, ws) {
  const probe = text.slice(0, 20);
  await focusPage(ctx.cdpPort, host, ws);
  await activateChrome(ctx.chromePath);
  await focusOrbField(ctx.cdpPort);
  await delay(150);
  await typeText(text);
  const typed = await waitForOrbField(ctx.cdpPort, (field) => field.value.includes(probe), 4000);
  if (!typed) {
    await focusOrbField(ctx.cdpPort);
    await delay(200);
    await typeText(text);
  }
  const field = await waitForOrbField(ctx.cdpPort, (item) => item.value.includes(probe), 3000);
  await delay(150);
  await pressKey(36);
  return { typed: Boolean(field), typedInto: (field?.value ?? "").slice(0, 120) };
}

export async function startBoxChat(ctx, host, text) {
  const before = chatStates(await listChats());
  const opened = await ensureBoxOpen(ctx, host);
  const sent = await submitInBox(ctx, host, text, opened?.ws);
  const chat = await waitForChat((item) => Boolean(startedSince([item], before)), 90_000);
  return {
    opened: Boolean(opened?.open),
    typed: sent.typed,
    typedInto: sent.typedInto,
    chat,
    chatId: chat?.chatId,
    continued: Boolean(chat && before.has(chat.chatId)),
    reason: chat
      ? undefined
      : sent.typed
        ? "chat never created"
        : "keystrokes never reached the box",
  };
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
