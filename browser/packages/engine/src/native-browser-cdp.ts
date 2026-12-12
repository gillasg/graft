import type { BrowserIdentity } from "./native-worker-identity.js";
import { onEngineInstall } from "./native-engine-install.js";
import {
  bindBrowserSession,
  ensureBrowserAttachment,
  holdBrowserDebugger,
} from "./native-browser-session.js";
import { currentInventoryTabs, refreshInventoryTab } from "./native-inventory-client.js";
import { browserSessionOwner } from "./native-browser-session.js";
import { claimAgentTab, groupAgentTab } from "./native-browser-groups.js";
import { closeChatTab, markAgentTabGrouped, trackAgentTab } from "./native-browser-tab-cleanup.js";
import { existingUserWindowId, noteLabel, noteSpace } from "./native-browser-spaces.js";
import { callClass, send as cdpSend } from "./cdp/send.js";
import {
  createBrowserContextNow,
  createTargetInContextNow,
  disposeBrowserContextNow,
  handleIsolatedBrowserReply,
  noteIsolatedBridgeSocket,
} from "./native-browser-isolated-contexts.js";

// A local CDP client (Playwright, Puppeteer) drives agent tabs through the debugger sessions the
// engine already owns. The bridge speaks CDP; this module forwards one command at a time to
// chrome.debugger and streams debugger events back. Only tabs a CDP client opened are enabled.

const enabled = new Map<number, string>();
let socket: WebSocket | undefined;
let identity: BrowserIdentity | undefined;

/** The executor socket is the same one browser.code cells use; remember it for CDP forwarding. */
export function noteCdpSocket(next: WebSocket, nextIdentity: BrowserIdentity): void {
  socket = next;
  identity = nextIdentity;
  // Isolated-context browser-level calls delegate to the bridge over this same socket.
  noteIsolatedBridgeSocket(next);
}

export function handleCdpMessage(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object" || !("kind" in candidate)) return false;
  // Replies to this extension's own delegated browser-level calls (isolated contexts).
  if (handleIsolatedBrowserReply(candidate)) return true;
  const message = candidate as Record<string, unknown>;
  if (message.kind === "cdp.bind") {
    const tabId = Number(message.tabId);
    const chatId = String(message.chatId ?? "");
    if (!Number.isSafeInteger(tabId) || !chatId) return true;
    bindBrowserSession(tabId, chatId);
    holdBrowserDebugger(tabId, true);
    enabled.set(tabId, chatId);
    void ensureBrowserAttachment(tabId, chatId).catch(() => undefined);
    return true;
  }
  if (message.kind === "cdp.newTab") {
    void newTab(
      String(message.id ?? ""),
      String(message.chatId ?? ""),
      String(message.url ?? ""),
      message.browserContextId ? String(message.browserContextId) : undefined,
    );
    return true;
  }
  if (message.kind === "cdp.createBrowserContext") {
    void browserContext(String(message.id ?? ""), "create");
    return true;
  }
  if (message.kind === "cdp.disposeBrowserContext") {
    void browserContext(
      String(message.id ?? ""),
      "dispose",
      String(message.browserContextId ?? ""),
    );
    return true;
  }
  if (message.kind === "cdp.closeTab") {
    void closeTab(String(message.id ?? ""), Number(message.tabId), String(message.chatId ?? ""));
    return true;
  }
  if (message.kind === "cdp.listTabs") {
    void listTabs(String(message.id ?? ""));
    return true;
  }
  if (message.kind === "cdp.release") {
    const tabId = Number(message.tabId);
    enabled.delete(tabId);
    holdBrowserDebugger(tabId, false);
    return true;
  }
  if (message.kind !== "cdp.command") return false;
  const id = String(message.id ?? "");
  const tabId = Number(message.tabId);
  const method = String(message.method ?? "");
  const params = (message.params ?? {}) as Record<string, unknown>;
  const sessionId = message.sessionId === undefined ? undefined : String(message.sessionId);
  void runCommand(id, tabId, method, params, sessionId);
  return true;
}

async function runCommand(
  id: string,
  tabId: number,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
): Promise<void> {
  try {
    const chatId = enabled.get(tabId) ?? identity?.clientInstanceId;
    if (!Number.isSafeInteger(tabId) || !chatId || !method) throw new Error("INVALID_CDP_COMMAND");
    bindBrowserSession(tabId, chatId);
    await ensureBrowserAttachment(tabId, chatId);
    const result = await cdpSend(
      sessionId ? { tabId, sessionId } : { tabId },
      method,
      params,
      commandOptions(method, params),
    );
    send({ kind: "cdp.result", id, result });
  } catch (error) {
    send({
      kind: "cdp.result",
      id,
      error: String(error instanceof Error ? error.message : error).slice(0, 4000),
    });
  }
}

async function listTabs(id: string): Promise<void> {
  try {
    const tabs = [];
    for (const tab of currentInventoryTabs()) {
      if (!/^https?:/i.test(tab.url)) continue;
      tabs.push({
        tabId: tab.target.tabId,
        targetId: await realTargetId(tab.target.tabId),
        url: tab.url,
        title: tab.title,
        ...(browserSessionOwner(tab.target.tabId)
          ? { owner: browserSessionOwner(tab.target.tabId) }
          : {}),
      });
    }
    send({ kind: "cdp.result", id, result: { tabs } });
  } catch (error) {
    send({
      kind: "cdp.result",
      id,
      error: String(error instanceof Error ? error.message : error).slice(0, 4000),
    });
  }
}

/**
 * Target.createBrowserContext / disposeBrowserContext for the local CDP endpoint. The calls
 * themselves run on the bridge's browser-level WebSocket session (see isolated-contexts
 * wiring): this handler only relays them, so both entry points share one browser session.
 */
async function browserContext(
  id: string,
  action: "create" | "dispose",
  browserContextId = "",
): Promise<void> {
  try {
    if (action === "create") {
      const created = await createBrowserContextNow();
      send({ kind: "cdp.result", id, result: { browserContextId: created } });
      return;
    }
    if (!browserContextId) throw new Error("INVALID_CDP_COMMAND");
    await disposeBrowserContextNow(browserContextId);
    send({ kind: "cdp.result", id, result: {} });
  } catch (error) {
    send({
      kind: "cdp.result",
      id,
      error: String(error instanceof Error ? error.message : error).slice(0, 4000),
    });
  }
}

async function newTab(
  id: string,
  chatId: string,
  url: string,
  browserContextId?: string,
): Promise<void> {
  try {
    if (!chatId) throw new Error("INVALID_CDP_COMMAND");
    const target =
      !url || /^about:blank$/i.test(url)
        ? "data:text/html,%3C!doctype html%3E%3Ctitle%3E%3C/title%3E"
        : url;
    // In an isolated browser context the tab is a CDP target, not a chrome.tabs.create call;
    // Chrome still gives it a tab id, and the normal tracking below takes over from there.
    // Otherwise the tab ALWAYS opens inside an existing Chrome window: a CDP client asking for
    // a new tab must never spawn a new window (spaceWindow() would create one behind the
    // user's back). With no window to name, windowId is omitted and Chrome picks its current
    // one; the only window ever created here is the isolated context's own, which the caller
    // asked for by naming a browserContextId.
    const windowId = browserContextId ? undefined : await existingUserWindowId();
    const tab = browserContextId
      ? await tabInContext(browserContextId, target)
      : await chrome.tabs.create({
          ...(windowId !== undefined ? { windowId } : {}),
          url: target,
          active: true,
        });
    // Let the initial document commit before a CDP client attaches; a blank frame tree makes
    // Playwright wait for a first navigation.
    await new Promise((done) => setTimeout(done, 300));
    if (tab.id === undefined) throw new Error("TARGET_LOST");
    trackAgentTab(tab.id, chatId, { url: target });
    bindBrowserSession(tab.id, chatId);
    markAgentTabGrouped(tab.id);
    claimAgentTab(tab.id);
    await groupAgentTab(tab.id, tab.windowId, chatId, "CDP");
    // The tab sits in the user's window, not a space window of its own: recording it as one
    // would let idle cleanup close the user's window with the session's tabs.
    noteSpace(chatId, "tabs");
    const known = await refreshInventoryTab(tab.id);
    if (!known) throw new Error("TARGET_LOST");
    noteLabel(chatId, tab.id, known.url);
    enableTab(tab.id, chatId);
    send({ kind: "cdp.tab", id, tab: known, targetId: await realTargetId(tab.id) });
  } catch (error) {
    send({ kind: "cdp.tab", id, error: String(error instanceof Error ? error.message : error) });
  }
}

async function closeTab(id: string, tabId: number, chatId: string): Promise<void> {
  try {
    enabled.delete(tabId);
    holdBrowserDebugger(tabId, false);
    await closeChatTab(chatId || "cdp", tabId, { anyChat: true });
    send({ kind: "cdp.tab", id, closed: true });
  } catch (error) {
    send({ kind: "cdp.tab", id, error: String(error instanceof Error ? error.message : error) });
  }
}

/** The chrome tab behind a target created inside an isolated browser context. */
async function tabInContext(browserContextId: string, url: string): Promise<chrome.tabs.Tab> {
  const targetId = await createTargetInContextNow(browserContextId, url);
  await new Promise((done) => setTimeout(done, 300));
  const targets = await chrome.debugger.getTargets().catch(() => []);
  const found = targets.find((target) => target.id === targetId && target.tabId !== undefined);
  if (!found?.tabId)
    throw new Error("ISOCTX_TAB_UNAVAILABLE: Chrome exposed no tab for the isolated target");
  const tab = await chrome.tabs.get(found.tabId).catch(() => undefined);
  if (!tab)
    throw new Error("ISOCTX_TAB_UNAVAILABLE: Chrome exposed no tab for the isolated target");
  return tab;
}

/** Chrome's own target id for the tab; clients match it against the main frame id. */
async function realTargetId(tabId: number): Promise<string> {
  const targets = await chrome.debugger.getTargets();
  const found = targets.find((target) => target.tabId === tabId && target.type === "page");
  if (!found) throw new Error("TARGET_LOST");
  return found.id;
}

function enableTab(tabId: number, chatId: string): void {
  holdBrowserDebugger(tabId, true);
  enabled.set(tabId, chatId);
  void ensureBrowserAttachment(tabId, chatId).catch(() => undefined);
}

function commandOptions(
  method: string,
  params: Record<string, unknown>,
): { label: string; ms?: number } {
  if (callClass(method) !== "eval") return { label: "runCommand" };
  const timeout = params.timeout;
  const ms =
    typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0 ? timeout : 5_000;
  return { label: "runCommand", ms };
}

function send(message: Record<string, unknown>): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

onEngineInstall(() => {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (source.tabId === undefined || !enabled.has(source.tabId) || !socket) return;
    send({
      kind: "cdp.event",
      tabId: source.tabId,
      method,
      params,
      ...(source.sessionId ? { sessionId: source.sessionId } : {}),
    });
  });
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (source.tabId === undefined || !enabled.has(source.tabId)) return;
    send({ kind: "cdp.detached", tabId: source.tabId, reason });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    enabled.delete(tabId);
  });
});
