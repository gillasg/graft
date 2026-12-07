// One-time sign-in codes the site sent by email or text: read from the user's webmail sessions
// (Gmail's feed, and any already-open Outlook or Proton tab) and from Google Messages for web when
// it is paired. The engine types the code; agent code only learns whether one was found and where
// from. Messages about a payment, a transfer or a card are skipped: those codes approve money, not
// a sign-in. Every read is read-only and never raises a window or focuses a tab.

import {
  brandOf,
  codeIn,
  scanWebmail,
  snapshotWebmail,
  type WebmailPorts,
  type WebmailSourceSummary,
  type WebmailTab,
} from "./native-browser-webmail.js";

export { codeIn };

export interface InboxCode {
  /** The code, when the message carried one (never a link's secret). */
  code?: string;
  /** A verification link on the site's own domain, when the message carried one. */
  link?: string;
  from: "gmail" | "outlook" | "proton" | "messages";
  account?: string;
  /** "timeout": the mailboxes were read and nothing arrived; "no-session": nothing to read. */
  status: "found" | "timeout" | "no-session";
  /** What was read, per webmail source: counts only, never text. */
  checked: WebmailSourceSummary[];
  waitedMs: number;
}

const MESSAGES_URL = "https://messages.google.com/web/conversations";
const POLL_MS = 4_000;

async function messagesTab(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ url: "https://messages.google.com/web/*" });
  return tab?.id;
}

/** The conversation list's previews, newest first. */
async function messagePreviews(tabId: number): Promise<string[]> {
  const [result] = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: () =>
        [...document.querySelectorAll("mws-conversation-list-item")]
          .slice(0, 8)
          .map((item) => (item as HTMLElement).innerText.replace(/\s+/g, " ").trim()),
    })
    .catch(() => []);
  return Array.isArray(result?.result) ? (result.result as string[]) : [];
}

/** What Google Messages shows before the code is asked for, so only a new text counts. */
export async function messagesSnapshot(): Promise<Set<string>> {
  const tabId = await messagesTab();
  return new Set(tabId === undefined ? [] : await messagePreviews(tabId));
}

// A tab opened just now has no "before": only previews stamped a minute or two ago count.
const JUST_NOW = /\b(now|just now|[1-3] ?min)\b/i;

async function messagesCode(
  brand: string,
  before: Set<string> | undefined,
): Promise<string | undefined> {
  const tabId = await messagesTab();
  if (tabId === undefined) return undefined;
  const fresh = (await messagePreviews(tabId)).filter((text) =>
    before ? !before.has(text) : JUST_NOW.test(text),
  );
  const ranked = [
    ...fresh.filter((text) => text.toLowerCase().includes(brand)),
    ...fresh.filter((text) => !text.toLowerCase().includes(brand)),
  ];
  for (const text of ranked) {
    const code = codeIn(text);
    if (code) return code;
  }
  return undefined;
}

/** The visible message rows of a signed-in webmail tab, newest first. */
async function readPreviewLines(tabId: number): Promise<string[]> {
  const [result] = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: () => {
        const clean = (text: string | null | undefined) =>
          String(text ?? "")
            .replace(/\s+/g, " ")
            .trim();
        const host = location.hostname;
        const rows = /(^|\.)mail\.google\.com$/.test(host)
          ? [...document.querySelectorAll("tr.zA, [role=row]")].slice(0, 12)
          : /(^|\.)mail\.proton/.test(host)
            ? [
                ...document.querySelectorAll(
                  "[data-testid=message-item], [data-shortcut-target=message]",
                ),
              ].slice(0, 12)
            : [
                ...document.querySelectorAll(
                  "[role=option], [role=listitem], [data-convid], .ms-List-cell",
                ),
              ].slice(0, 12);
        return rows
          .map((row) => {
            const subject = clean(
              row.querySelector(
                "[data-legacy-thread-name], [data-testid=message-subject], .lvhighlight",
              )?.textContent,
            );
            const body = clean(row.textContent).slice(0, 400);
            return subject ? `${subject} ${body}` : body;
          })
          .filter(Boolean);
      },
    })
    .catch(() => []);
  return Array.isArray(result?.result) ? (result.result as string[]) : [];
}

const webmailPorts: WebmailPorts = {
  fetchText: async (url) => {
    const response = await fetch(url, { credentials: "include" }).catch(() => undefined);
    if (!response?.ok) return undefined;
    return response.text();
  },
  openTabs: async () => (await chrome.tabs.query({})) as WebmailTab[],
  readPreviewLines,
};

/**
 * Waits for a code or verification link sent to the user's own mailboxes since `since`, reading
 * Gmail (every signed-in account), any open Outlook or Proton tab, and Google Messages for web.
 * `before` is the Messages snapshot taken when the code was requested.
 */
export async function waitForInboxCode(
  site: string,
  options: { since: number; before?: Set<string>; waitMs?: number },
): Promise<InboxCode> {
  const started = Date.now();
  const brand = brandOf(site);
  const opened = await openMessages();
  const before = opened === undefined ? options.before : undefined;
  const waitMs = Math.min(Math.max(options.waitMs ?? 90_000, 5_000), 300_000);
  // One signal ends both readers: the first answer wins and the other stops polling.
  const state = { done: false };
  // Previews already on screen when the code was asked for are never read as the new code; a
  // signed-in webmail tab can hold an old one for the same site.
  const seen = await snapshotWebmail(webmailPorts).catch(() => new Set<string>());
  const scan = scanWebmail(
    { ...webmailPorts, stopped: () => state.done },
    {
      site,
      since: options.since,
      waitMs,
      pollMs: POLL_MS,
      before: seen,
    },
  );
  const messages = messagesUntil(brand, before, waitMs, state);
  try {
    const raced = await Promise.race([
      scan.then((value) => ({ kind: "webmail" as const, value })),
      messages.then((value) => ({ kind: "messages" as const, value })),
    ]);
    if (raced.kind === "messages" && raced.value) return raced.value;
    const webmail = raced.kind === "webmail" ? raced.value : await scan;
    const answer = webmailAnswer(webmail, started);
    if (answer.status === "found") return answer;
    // A text can land while the webmail loop was finishing: one last look before saying so.
    const last = await messagesCode(brand, before).catch(() => undefined);
    return last
      ? {
          code: last,
          from: "messages",
          status: "found",
          checked: webmail.sources,
          waitedMs: Date.now() - started,
        }
      : answer;
  } finally {
    state.done = true;
    if (opened !== undefined) await chrome.tabs.remove(opened).catch(() => undefined);
  }
}

function webmailAnswer(scan: Awaited<ReturnType<typeof scanWebmail>>, started: number): InboxCode {
  const finding = scan.finding;
  return {
    ...(finding?.code ? { code: finding.code } : {}),
    ...(finding?.link ? { link: finding.link } : {}),
    from: finding?.provider ?? "gmail",
    ...(finding?.account ? { account: finding.account } : {}),
    status: scan.status,
    checked: scan.sources,
    waitedMs: Math.max(scan.waitedMs, Date.now() - started),
  };
}

/** A text's code, or undefined at the deadline. Stops at once when the webmail reader wins. */
async function messagesUntil(
  brand: string,
  before: Set<string> | undefined,
  waitMs: number,
  state: { done: boolean },
): Promise<InboxCode | undefined> {
  const deadline = Date.now() + waitMs;
  while (!state.done && Date.now() < deadline) {
    const code = await messagesCode(brand, before).catch(() => undefined);
    if (code) return { code, from: "messages", status: "found", checked: [], waitedMs: 0 };
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return undefined;
}

/** Opens Google Messages in the background when it is not open, so a paired phone's texts show. */
async function openMessages(): Promise<number | undefined> {
  if ((await messagesTab()) !== undefined) return undefined;
  const tab = await chrome.tabs.create({ url: MESSAGES_URL, active: false }).catch(() => undefined);
  return tab?.id;
}

export { MESSAGES_URL };
