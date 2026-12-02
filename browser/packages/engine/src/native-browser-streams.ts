// page.streams: WebSocket, server-sent event and (opt-in) RTCDataChannel messages of one tab, kept
// in a bounded, scrubbed ring and described as compact stream descriptors. Strictly lazy: a tab
// with no started tap costs one Map lookup per debugger event, and no domain is enabled for it.
import { send } from "./cdp/send.js";
import { disarmTap } from "./stealth.js";
import { holdBrowserDebugger } from "./native-browser-session.js";
import { onEngineInstall } from "./native-engine-install.js";
import { publishBrowserEvent } from "./native-browser-events.js";
import { recorderOf } from "./native-browser-network.js";
import {
  BINARY_MAX,
  Ring,
  dropTap,
  installTap,
  tapName,
  type TapSpec,
  readFilter,
  removeTap,
  scrubText,
  shapeOf,
  toPayload,
  urlPattern,
  waitMs,
  type PayloadFormat,
  type RealtimeItem,
} from "./native-browser-realtime.js";

export type StreamKind = "ws" | "sse" | "webrtc";
export interface StreamFrame extends RealtimeItem {
  kind: StreamKind;
  direction: "received" | "sent";
  stream: string;
  format: PayloadFormat;
  bytes: number;
  truncated: boolean;
  event?: string;
}
interface Descriptor {
  url: string;
  kind: StreamKind;
  directions: Set<string>;
  formats: Set<string>;
  events: Set<string>;
  schema: Record<string, Set<string>>;
  samples: number;
}
interface Socket {
  url: string;
  /** "before-attach": the socket opened before streams.start(); its URL came from page.network. */
  opened: "before-attach" | "observed";
  frames: number;
  lastAt: number;
}
interface TabStreams {
  ring: Ring<StreamFrame>;
  sockets: Map<string, Socket>;
  urls: Map<string, string>;
  descriptors: Map<string, Descriptor>;
  webrtc?: string;
  open: Set<string>;
}

export const STREAM_EVENT = "Graft.streamFrame";
/** The WebRTC tap's binding and restore switch: random per worker, so neither names Graft. */
export const RTC_TAP: TapSpec = {
  label: "WebRTC data-channel tap",
  binding: tapName(),
  off: tapName(),
  source: "",
  wraps: [
    "RTCDataChannel.prototype.send",
    "RTCDataChannel.prototype.addEventListener",
    "RTCDataChannel.prototype.onmessage",
  ],
};
const RTC_BINDING = RTC_TAP.binding;
const tabs = new Map<number, TabStreams>();
type Recorded = Map<string, { url: string; type: string; status?: number; done: boolean }>;
let recordedOf = (tabId: number): Recorded | undefined => recorderOf(tabId)?.entries;

/** Tests feed the always-on network recorder's entries without CDP. */
export function streamsRecorderForTest(source: (tabId: number) => Recorded | undefined): void {
  recordedOf = source;
}
const listeners = new Set<(tabId: number, frame: StreamFrame) => void>();

/** Live watchers (and tests) hear every stored frame without polling. */
export function onStreamFrame(listener: (tabId: number, frame: StreamFrame) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function streamsActive(tabId: number): boolean {
  return tabs.has(tabId);
}

function describe(entry: TabStreams, frame: StreamFrame): void {
  const url = urlPattern(frame.url);
  const key = `${frame.kind} ${url}`;
  const found = entry.descriptors.get(key) ?? {
    url,
    kind: frame.kind,
    directions: new Set(),
    formats: new Set(),
    events: new Set(),
    schema: {},
    samples: 0,
  };
  found.samples++;
  found.directions.add(frame.direction);
  found.formats.add(frame.format);
  if (frame.event) found.events.add(frame.event);
  for (const [path, type] of Object.entries(shapeOf(frame.json)))
    if (Object.keys(found.schema).length < 80 || found.schema[path])
      (found.schema[path] ??= new Set()).add(type);
  entry.descriptors.set(key, found);
}

interface RawFrame {
  kind: StreamKind;
  direction: "received" | "sent";
  stream: string;
  url: string;
  data: unknown;
  binary?: boolean;
  event?: string;
}

/** Stores one frame (scrubbed, capped) and tells watchers. Exported for the CDP-free tests. */
export function recordFrame(tabId: number, raw: RawFrame): StreamFrame | undefined {
  const entry = tabs.get(tabId);
  if (!entry) return undefined;
  const payload = toPayload(raw.data, raw.binary);
  const frame = entry.ring.push({
    at: Date.now(),
    kind: raw.kind,
    direction: raw.direction,
    stream: raw.stream,
    url: scrubText(raw.url),
    data: payload.data,
    bytes: payload.bytes,
    truncated: payload.truncated,
    format: payload.format,
    ...(payload.json === undefined ? {} : { json: payload.json }),
    ...(raw.event ? { event: scrubText(raw.event) } : {}),
  });
  describe(entry, frame);
  for (const listener of listeners) listener(tabId, frame);
  publishBrowserEvent(tabId, STREAM_EVENT, frame as unknown as Record<string, unknown>);
  return frame;
}

type Params = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The socket a frame belongs to; one opened before start() takes its URL from the recorder. */
function socketOf(tabId: number, entry: TabStreams, id: string): Socket {
  let socket = entry.sockets.get(id);
  if (!socket) {
    const url = entry.urls.get(id) ?? recordedOf(tabId)?.get(id)?.url ?? "";
    socket = { url, opened: "before-attach", frames: 0, lastAt: 0 };
    entry.sockets.set(id, socket);
    if (url) entry.urls.set(id, url);
  }
  return socket;
}

function wsFrame(
  tabId: number,
  entry: TabStreams,
  params: Params,
  direction: "received" | "sent",
): RawFrame {
  const id = text(params.requestId);
  const response = (params.response ?? {}) as Params;
  const socket = socketOf(tabId, entry, id);
  socket.frames++;
  socket.lastAt = Date.now();
  return {
    kind: "ws",
    direction,
    stream: id,
    url: socket.url,
    data: response.payloadData,
    binary: response.opcode === 2,
  };
}

function rtcFrame(params: Params): RawFrame | undefined {
  if (params.name !== RTC_BINDING) return undefined;
  try {
    const message = JSON.parse(text(params.payload)) as Params;
    return {
      kind: "webrtc",
      direction: message.direction === "sent" ? "sent" : "received",
      stream: text(message.label) || "datachannel",
      url: text(message.url),
      data: message.data,
      binary: message.binary === true,
    };
  } catch {
    return undefined;
  }
}

/** Turns one debugger event into a frame, or notes stream bookkeeping. */
export function streamEvent(tabId: number, method: string, params: Params): void {
  const entry = tabs.get(tabId);
  if (!entry) return;
  const id = text(params.requestId);
  if (method === "Network.webSocketCreated") {
    entry.urls.set(id, text(params.url));
    entry.sockets.set(id, { url: text(params.url), opened: "observed", frames: 0, lastAt: 0 });
    entry.open.add(id);
  } else if (method === "Network.requestWillBeSent" && params.type === "EventSource")
    entry.urls.set(id, text((params.request as Params | undefined)?.url));
  else if (method === "Network.webSocketClosed") entry.open.delete(id);
  else if (method === "Network.webSocketFrameReceived")
    recordFrame(tabId, wsFrame(tabId, entry, params, "received"));
  else if (method === "Network.webSocketFrameSent")
    recordFrame(tabId, wsFrame(tabId, entry, params, "sent"));
  else if (method === "Network.eventSourceMessageReceived")
    recordFrame(tabId, {
      kind: "sse",
      direction: "received",
      stream: id,
      url: entry.urls.get(id) ?? "",
      data: params.data,
      event: text(params.eventName) || "message",
    });
  else if (method === "Runtime.bindingCalled") {
    const frame = rtcFrame(params);
    if (frame && entry.webrtc !== undefined) recordFrame(tabId, frame);
  }
}

// Wraps RTCDataChannel send and message delivery in the page; reports through the binding. A binary
// payload (an ArrayBuffer, a typed array or a Blob) is base64-encoded up to BINARY_MAX characters,
// so a decoder receives bytes instead of the empty string a JSON payload can only carry.
export function rtcTapSource(): string {
  const off = JSON.stringify(RTC_TAP.off);
  return `(() => {
  if (!window.RTCDataChannel || window[${off}]) return;
  const cap = ${BINARY_MAX};
  const encode = (view) => {
    let text = "";
    const end = Math.min(view.length, Math.floor(cap / 4) * 3);
    for (let i = 0; i < end; i++) text += String.fromCharCode(view[i]);
    return btoa(text);
  };
  const viewOf = (data) => data instanceof ArrayBuffer ? new Uint8Array(data)
    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;
  const report = (channel, direction, binary, data) => {
    try {
      const fn = window[${JSON.stringify(RTC_BINDING)}];
      if (fn) fn(JSON.stringify({direction, label: channel.label, url: location.origin + '#datachannel:' + channel.label, binary, data: String(data || "").slice(0, cap)}));
    } catch {}
  };
  const tell = (channel, direction, data) => {
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      data.arrayBuffer().then((buffer) => report(channel, direction, true, encode(new Uint8Array(buffer)))).catch(() => {});
      return;
    }
    const view = typeof data === 'string' ? undefined : viewOf(data);
    report(channel, direction, view !== undefined, view ? encode(view) : data);
  };
  const proto = RTCDataChannel.prototype, send = proto.send;
  proto.send = function (data) { tell(this, 'sent', data); return send.apply(this, arguments); };
  const add = proto.addEventListener;
  const seen = new WeakSet();
  const watch = (channel) => { if (seen.has(channel)) return; seen.add(channel); add.call(channel, 'message', (event) => tell(channel, 'received', event.data)); };
  proto.addEventListener = function (type) { if (type === 'message') watch(this); return add.apply(this, arguments); };
  const desc = Object.getOwnPropertyDescriptor(proto, 'onmessage');
  if (desc && desc.set) Object.defineProperty(proto, 'onmessage', {...desc, set(value) { watch(this); desc.set.call(this, value); }});
  Object.defineProperty(window, ${off}, {configurable: true, value: () => {
    proto.send = send; proto.addEventListener = add;
    if (desc) Object.defineProperty(proto, 'onmessage', desc);
    delete window[${off}];
  }});
})();`;
}

function rtcTap(): TapSpec {
  return { ...RTC_TAP, source: rtcTapSource() };
}

function newTab(): TabStreams {
  return {
    ring: new Ring(),
    sockets: new Map(),
    urls: new Map(),
    descriptors: new Map(),
    open: new Set(),
  };
}

async function start(tabId: number, options: Params): Promise<unknown> {
  let entry = tabs.get(tabId);
  if (!entry) {
    entry = newTab();
    tabs.set(tabId, entry);
    holdBrowserDebugger(tabId, true);
    await send({ tabId }, "Network.enable", undefined, { label: "streams" });
  }
  if (options.webrtc === true && entry.webrtc === undefined) {
    entry.webrtc = "";
    entry.webrtc = await installTap(tabId, rtcTap());
  }
  return { streaming: true, webrtc: entry.webrtc !== undefined, frames: entry.ring.items.length };
}

/** Ends the tap: waiters get null, the page script and binding go, the debugger is released. */
export async function stopStreams(tabId: number): Promise<{ stopped: boolean }> {
  const entry = tabs.get(tabId);
  if (!entry) return { stopped: false };
  tabs.delete(tabId);
  entry.ring.close();
  // Network stays on: the tab's actions and page.network share that domain.
  if (entry.webrtc !== undefined) await removeTap(tabId, rtcTap(), entry.webrtc);
  holdBrowserDebugger(tabId, false);
  return { stopped: true };
}

function descriptors(entry: TabStreams): unknown[] {
  return [...entry.descriptors.values()].map((found) => ({
    url: found.url,
    protocol: found.kind,
    direction: [...found.directions].join("+"),
    formats: [...found.formats],
    ...(found.events.size ? { events: [...found.events].slice(0, 20) } : {}),
    schema: Object.fromEntries(
      Object.entries(found.schema).map(([path, types]) => [path, [...types].join("|")]),
    ),
    samples: found.samples,
  }));
}

/** Sockets this tab has: seen by the tap, plus open (101) ones page.network saw before start(). */
function sockets(tabId: number, entry: TabStreams): unknown[] {
  const out = new Map<string, Socket>(entry.sockets);
  for (const [id, found] of recordedOf(tabId) ?? [])
    if (found.type === "WebSocket" && found.status === 101 && !found.done && !out.has(id))
      out.set(id, { url: found.url, opened: "before-attach", frames: 0, lastAt: 0 });
  return [...out].map(([stream, socket]) => ({ stream, ...socket, url: scrubText(socket.url) }));
}

function state(tabId: number): Record<string, unknown> {
  const entry = tabs.get(tabId);
  if (!entry) return { streaming: false, frames: 0 };
  return {
    streaming: true,
    frames: entry.ring.items.length,
    sockets: sockets(tabId, entry),
    dropped: entry.ring.dropped,
  };
}

/**
 * Frames, newest last. With `since` (a frame's seq, or a previous `next`) it pages:
 * {frames, next, missed}, where `missed` counts frames after the cursor the ring already evicted.
 * Without it the plain array is returned, as before.
 */
function list(entry: TabStreams, options: Params): unknown {
  const filter = readFilter(options);
  const limit = Number(options.limit) || 200;
  if (filter.since === undefined) return entry.ring.list(filter, limit);
  const frames = entry.ring.list(filter, Infinity).slice(0, limit);
  const oldest = entry.ring.items[0]?.seq ?? entry.ring.seq + 1;
  return {
    frames,
    next: frames.at(-1)?.seq ?? filter.since,
    missed: Math.max(0, oldest - filter.since - 1),
  };
}

export async function streamsCall(tabId: number, action: string, options: Params) {
  if (action === "start") return start(tabId, options);
  if (action === "stop") return stopStreams(tabId);
  if (action === "state") return state(tabId);
  const entry = tabs.get(tabId);
  if (action === "waitFor") {
    const ready = entry ?? (await start(tabId, options), tabs.get(tabId));
    return ready ? ready.ring.waitFor(readFilter(options), waitMs(options)) : null;
  }
  if (!entry) throw new Error("Not streaming: call page.streams.start() first");
  if (action === "list") return list(entry, options);
  if (action === "describe") return descriptors(entry);
  if (action === "clear") {
    entry.ring.items.length = 0;
    entry.descriptors.clear();
    return { cleared: true };
  }
  throw new Error("UNSUPPORTED: page.streams." + action);
}

/** Exported for tests: a tab created without Chrome (no CDP). */
export function streamsTabForTest(tabId: number): void {
  tabs.set(tabId, newTab());
}

onEngineInstall(() => {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (source.tabId !== undefined && tabs.has(source.tabId) && !source.sessionId)
      streamEvent(source.tabId, method, (params ?? {}) as Params);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    tabs.get(tabId)?.ring.close();
    tabs.delete(tabId);
    disarmTap(tabId, RTC_TAP.label);
  });
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId === undefined) return;
    const entry = tabs.get(source.tabId);
    entry?.ring.close();
    tabs.delete(source.tabId);
    if (entry?.webrtc !== undefined) dropTap(source.tabId, RTC_TAP);
  });
});
