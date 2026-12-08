import {
  BrowserContextHandoffSchema,
  PiBrowserContextRecordSchema,
  type BrowserTargetKey,
  type PiBrowserContextRecord,
} from "@graft/protocol";
import {
  currentInventoryTabs,
  refreshInventoryTab,
} from "@browserkit/engine/native-inventory-client";
import { handoffKey, clearAutoPrompt, readChatContext } from "./browser-context-storage.js";
import { NativeClaimBrowserContextSubmitResponseSchema } from "./native-extension-message.js";
import { isPageScopeAllowed } from "./native-worker-tabs.js";

const MENU_ADD_CONTEXT = "graft.add-page-context";

/** Extra page tools (React pick, translate, area capture) add their menu items and clicks here. */
interface ExtraMenus {
  items: chrome.contextMenus.CreateProperties[];
  click(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab): boolean;
}
let extraMenus: ExtraMenus | undefined;
export function setExtraContextMenus(menus: ExtraMenus): void {
  extraMenus = menus;
  registerMenus();
}

export function installNativeBrowserContextMenus(ensureExecutor: () => Promise<unknown>): void {
  chrome.contextMenus.onClicked.addListener((info, tab) =>
    handleContextMenuClick(info, tab, ensureExecutor),
  );
  chrome.runtime.onInstalled.addListener(() => registerMenus());
  chrome.runtime.onStartup.addListener(() => registerMenus());
  registerMenus();
}

function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab | undefined,
  ensureExecutor: () => Promise<unknown>,
): void {
  if (tab && extraMenus?.click(info, tab)) return;
  if (!isContextMenuClick(info, tab)) return;
  if (tab.windowId !== undefined && isSafePageUrl(info.pageUrl ?? tab.url ?? ""))
    void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
  void captureContext(info, tab, ensureExecutor).catch(() => undefined);
}

function isContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab | undefined,
): tab is chrome.tabs.Tab & { id: number; windowId: number } {
  return (
    typeof info.menuItemId === "string" &&
    isMenuAction(info.menuItemId) &&
    tab?.id !== undefined &&
    tab.windowId !== undefined &&
    tab.windowId >= 0 &&
    isSafePageUrl(info.pageUrl ?? tab.url ?? "")
  );
}

function isMenuAction(action: string): boolean {
  return action === MENU_ADD_CONTEXT;
}

async function captureContext(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab & { id: number; windowId: number },
  ensureExecutor: () => Promise<unknown>,
): Promise<void> {
  await ensureExecutor();
  const source = await sourceForTab(tab.id);
  const context = createContextRecord(info, tab, source?.target);
  if (!context) return;
  const handoff = createContextHandoff(tab.windowId, context);
  await chrome.storage.session.set({ [handoffKey(handoff.invocationId)]: handoff });
}

async function sourceForTab(tabId: number) {
  return (
    (await refreshInventoryTab(tabId)) ??
    currentInventoryTabs().find((candidate) => candidate.target.tabId === tabId)
  );
}

function createContextRecord(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab,
  target: BrowserTargetKey | undefined,
) {
  const capturedUrl = info.pageUrl ?? tab.url;
  if (!target || !capturedUrl || !isSafePageUrl(capturedUrl)) return undefined;
  const selection = info.selectionText?.trim();
  const result = PiBrowserContextRecordSchema.safeParse({
    contextId: crypto.randomUUID(),
    kind: selection ? "selection" : "page",
    capturedAt: new Date().toISOString(),
    target,
    url: capturedUrl,
    ...contextFavicon(tab),
    ...(tab.title ? { title: tab.title.slice(0, 512) } : {}),
    ...(selection
      ? {
          selectedText: selection.slice(0, 8000),
          ...(selection.length > 8000 ? { selectionTruncated: true } : {}),
        }
      : {}),
  });
  return result.success ? result.data : undefined;
}

function createContextHandoff(windowId: number, context: PiBrowserContextRecord) {
  return BrowserContextHandoffSchema.parse({
    invocationId: crypto.randomUUID(),
    windowId,
    context,
  });
}

function registerMenus(): void {
  void chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ADD_CONTEXT,
      title: "Add to Graft Chat",
      contexts: ["page", "selection"],
    });
    for (const item of extraMenus?.items ?? []) chrome.contextMenus.create(item);
  });
}

/**
 * Page context for a tab, ready to hand to the side panel: the selection (or other text, such as
 * a picked component) when given, with an optional prompt that sends at once.
 */
export async function handTabContext(
  tab: chrome.tabs.Tab,
  ensureExecutor: () => Promise<unknown>,
  text?: string,
  autoPrompt?: string,
): Promise<boolean> {
  if (tab.id === undefined || tab.windowId === undefined || tab.windowId < 0) return false;
  await ensureExecutor();
  const source = await sourceForTab(tab.id);
  const context = createContextRecord(
    {
      menuItemId: MENU_ADD_CONTEXT,
      editable: false,
      ...(tab.url ? { pageUrl: tab.url } : {}),
      ...(text ? { selectionText: text } : {}),
    },
    tab,
    source?.target,
  );
  if (!context) return false;
  const handoff = BrowserContextHandoffSchema.parse({
    invocationId: crypto.randomUUID(),
    windowId: tab.windowId,
    context,
    ...(autoPrompt ? { autoPrompt } : {}),
  });
  await chrome.storage.session.set({ [handoffKey(handoff.invocationId)]: handoff });
  return true;
}

function isSafePageUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function contextFavicon(tab: chrome.tabs.Tab): { favIconUrl?: string } {
  return tab.favIconUrl && isSafePageUrl(tab.favIconUrl)
    ? { favIconUrl: tab.favIconUrl.slice(0, 2048) }
    : {};
}

export async function captureCurrentPage(
  ensureExecutor: () => Promise<unknown>,
): Promise<PiBrowserContextRecord | undefined> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs[0];
  if (tab?.id === undefined || !tab.url || !isSafePageUrl(tab.url)) return undefined;
  await ensureExecutor();
  const source = await sourceForTab(tab.id);
  return createContextRecord(
    { menuItemId: MENU_ADD_CONTEXT, pageUrl: tab.url, editable: false },
    tab,
    source?.target,
  );
}

export async function captureTabPage(
  tabId: number,
  ensureExecutor: () => Promise<unknown>,
): Promise<PiBrowserContextRecord | undefined> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !isSafePageUrl(tab.url)) return;
  await ensureExecutor();
  const source = await sourceForTab(tabId);
  return createContextRecord(
    { menuItemId: MENU_ADD_CONTEXT, pageUrl: tab.url, editable: false },
    tab,
    source?.target,
  );
}

const claimedContextSubmissions = new Set<string>();

export async function claimBrowserContextSubmit(
  sender: chrome.runtime.MessageSender,
  chatId: string,
  invocationId: string,
): Promise<unknown> {
  if (!isPageScopeAllowed(sender, { kind: "chat", chatId })) return invalidSender();
  const claimKey = `${chatId}/${invocationId}`;
  if (claimedContextSubmissions.has(claimKey)) return alreadyClaimed();
  claimedContextSubmissions.add(claimKey);
  const draft = await readChatContext(chatId);
  if (draft?.invocationId !== invocationId || !draft.autoPrompt) return unavailable();
  const prompt = draft.autoPrompt;
  await clearAutoPrompt(chatId, invocationId);
  return NativeClaimBrowserContextSubmitResponseSchema.parse({ ok: true, prompt });
}

function invalidSender() {
  return NativeClaimBrowserContextSubmitResponseSchema.parse({ ok: false, code: "INVALID_SENDER" });
}

function alreadyClaimed() {
  return NativeClaimBrowserContextSubmitResponseSchema.parse({
    ok: false,
    code: "ALREADY_CLAIMED",
  });
}

function unavailable() {
  return NativeClaimBrowserContextSubmitResponseSchema.parse({ ok: false, code: "UNAVAILABLE" });
}
