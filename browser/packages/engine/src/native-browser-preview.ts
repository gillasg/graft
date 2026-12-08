import { send } from "./cdp/send.js";
import { engineConfig } from "./engine-config.js";
import { withBrowserDebugger } from "./native-browser-session.js";

// Live previews of the tabs a chat's agent works in, for its chat page.
// - Split view: one preview, the tab touched last, only while that tab is not visible.
// - Thumbnails: every recently touched tab (up to four), refreshed while the agent works, with
//   the last-touched one marked, so the chat page can stack them beside the conversation.
// In both, a tab the user can already see (active, or in a split view) has no preview: a side
// panel beside the agent's own tab shows none, and one appears as soon as the user looks away.
// A card scrolled out of view asks for a pause, so an offscreen preview stops capturing.
const FRAME_MS = 1000;
const LINGER_MS = { split: 4000, thumbnails: 60_000 };
const MAX_THUMBNAILS = 4;
type SplitTab = chrome.tabs.Tab & { splitViewId?: number };
type View = "split" | "thumbnails";
type PreviewState = "connecting" | "live" | "paused" | "unavailable" | "idle";
interface Preview {
  tabId: number;
  lastActivity: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  view: View;
  /** No chip is on screen for it: keep the lease, stop the screenshots. */
  paused: boolean;
  state: PreviewState;
  firstFrameShown: boolean;
  topTone: "light" | "dark" | undefined;
}
const previews = new Map<string, Map<number, Preview>>();
const latest = new Map<string, number>();

export async function notePreviewActivity(chatId: string, tabId: number): Promise<void> {
  const view = await engineConfig.agentView(chatId).catch((): View => "split");
  const tabs = previews.get(chatId) ?? new Map<number, Preview>();
  previews.set(chatId, tabs);
  latest.set(chatId, tabId);
  const current = tabs.get(tabId);
  if (current && current.view === view) {
    current.lastActivity = Date.now();
    return;
  }
  for (const preview of [...tabs.values()])
    if (preview.view !== view || view === "split") stop(chatId, preview);
  while (tabs.size >= MAX_THUMBNAILS) {
    const oldest = [...tabs.values()].sort((a, b) => a.lastActivity - b.lastActivity)[0];
    if (oldest) stop(chatId, oldest);
  }
  const preview: Preview = {
    tabId,
    lastActivity: Date.now(),
    timer: undefined,
    view,
    paused: false,
    state: "connecting",
    firstFrameShown: false,
    topTone: undefined,
  };
  tabs.set(tabId, preview);
  // The poster frame comes first, so a card never sits blank while the loop spins up.
  schedule(chatId, preview, 0);
}

/** A card left the viewport (or came back): stop or resume its screenshots. */
export function setPreviewVisible(chatId: string, tabId: number, visible: boolean): void {
  const preview = previews.get(chatId)?.get(tabId);
  if (!preview || preview.paused === !visible) return;
  preview.paused = !visible;
  if (!visible) {
    if (preview.timer) clearTimeout(preview.timer);
    preview.timer = undefined;
    preview.state = "paused";
    publish(chatId, preview, undefined, undefined);
    return;
  }
  preview.state = "connecting";
  schedule(chatId, preview, 0);
}

function schedule(chatId: string, preview: Preview, delay: number): void {
  preview.timer = setTimeout(() => void frame(chatId, preview), delay);
}

function live(chatId: string, preview: Preview): boolean {
  return previews.get(chatId)?.get(preview.tabId) === preview;
}

async function frame(chatId: string, preview: Preview): Promise<void> {
  if (!live(chatId, preview)) return;
  if (Date.now() - preview.lastActivity > LINGER_MS[preview.view]) return stop(chatId, preview);
  const tab = (await chrome.tabs.get(preview.tabId).catch(() => undefined)) as SplitTab | undefined;
  if (!tab) return stop(chatId, preview);
  const visible = tab.active || (tab.splitViewId ?? -1) >= 0;
  if (visible) {
    preview.state = "unavailable";
    publish(chatId, preview, tab, null);
    return schedule(chatId, preview, FRAME_MS);
  }
  if (preview.paused) return;
  const capture = await captureFrame(preview.tabId).catch(() => null);
  if (!live(chatId, preview)) return;
  if (!capture) {
    preview.state = "unavailable";
    publish(chatId, preview, tab, null);
    return schedule(chatId, preview, FRAME_MS);
  }
  preview.state = "live";
  const firstframe = !preview.firstFrameShown;
  preview.firstFrameShown = true;
  publish(chatId, preview, tab, capture.image, firstframe, capture.topTone);
  schedule(chatId, preview, FRAME_MS);
}

async function captureFrame(
  tabId: number,
): Promise<{ image: string; topTone: "light" | "dark" | undefined }> {
  const data = await withBrowserDebugger(tabId, (debuggee) =>
    send(
      debuggee,
      "Page.captureScreenshot",
      { format: "jpeg", quality: 40, optimizeForSpeed: true },
      { label: "frame" },
    ),
  ).then((result) => (result as { data: string }).data);
  const image = "data:image/jpeg;base64," + data;
  return { image, topTone: await topToneOf(image).catch(() => undefined) };
}

/**
 * `light` or `dark` for the strip the card's header sits over, read from the frame's own top
 * rows: no second capture, and the page's DOM is never touched.
 */
async function topToneOf(image: string): Promise<"light" | "dark" | undefined> {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const bitmap = await createImageBitmap(await (await fetch(image)).blob()).catch(() => undefined);
  if (!bitmap) return undefined;
  const width = Math.max(1, Math.min(bitmap.width, 320));
  const height = Math.max(1, Math.min(bitmap.height, 32));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.drawImage(bitmap, 0, 0, width, height, 0, 0, width, height);
  const { data: pixels } = context.getImageData(0, 0, width, height);
  let total = 0;
  for (let index = 0; index < pixels.length; index += 4)
    total += 0.2126 * pixels[index]! + 0.7152 * pixels[index + 1]! + 0.0722 * pixels[index + 2]!;
  const average = total / Math.max(1, pixels.length / 4);
  return average > 140 ? "light" : "dark";
}

function stop(chatId: string, preview: Preview): void {
  if (preview.timer) clearTimeout(preview.timer);
  const tabs = previews.get(chatId);
  if (tabs?.get(preview.tabId) === preview) tabs.delete(preview.tabId);
  if (tabs?.size === 0) previews.delete(chatId);
  preview.state = "idle";
  publish(chatId, preview, undefined, null);
}

function publish(
  chatId: string,
  preview: Preview,
  tab: chrome.tabs.Tab | undefined,
  image: string | null | undefined,
  firstframe = false,
  topTone?: "light" | "dark",
) {
  if (topTone) preview.topTone = topTone;
  void chrome.runtime
    .sendMessage({
      kind: "graft.browser.preview",
      chatId,
      tabId: preview.tabId,
      view: preview.view,
      latest: latest.get(chatId) === preview.tabId,
      state: preview.state,
      firstframe,
      ...(preview.topTone ? { topTone: preview.topTone } : {}),
      title: tab?.title ?? "",
      url: tab?.url ?? "",
      image: image === undefined ? undefined : image,
    })
    .catch(() => undefined);
}
