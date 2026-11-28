import { send } from "./cdp/send.js";
import { unusableMainIds } from "./observe/usable-main.js";
import { viewportFingerprint, settleBrowserPage } from "./native-browser-navigation.js";
import { keepTreeBaseline, treeBaseline } from "./native-browser-tree-baselines.js";
import {
  type BrowserSemanticNode,
  BrowserExecutorResultSchema,
  type BrowserExecutorRequest,
  type BrowserExecutorResult,
  type BrowserTargetKey,
} from "@browserkit/protocol";
import {
  booleanProperty,
  textValue,
  type AxNode,
  type AxRef,
  sameTarget,
  targetIdentity,
  snapshotKey,
  type ScreenshotRef,
} from "./native-browser-common.js";
import { currentInventoryTabs } from "./native-inventory-client.js";
import { getAxTree, withDebugger } from "./native-browser-debugger.js";
import { onNode, queryNodes, scopedBackendIds, subtreeBackendIds } from "./native-browser-dom.js";
import { overlayBackendIds } from "./native-browser-overlay.js";
import { dropOwnOverlayNodes } from "./observe/own-overlay.js";
import { nestedLabels } from "./observe/nested-label.js";
import { controlHint, hintTargets } from "./observe/hints.js";
import { emptyScan, readPageScan, resolveClickables } from "./observe/scan.js";
import { matchesQuery } from "./observe/render-model.js";
import {
  attachClickables,
  capturedNodes,
  renderCaptured,
  type CaptureTree,
} from "./observe/view.js";
import { changedIds, rememberNodes } from "./observe/baseline.js";
import { CLICKABLE_NODE_LIMIT, type ResolvedClickable, type TreeNode } from "./observe/types.js";

interface Capture {
  viewport: { width: number; height: number };
  scrollX: number;
  scrollY: number;
  fingerprint: string;
  mimeType: "image/jpeg" | "image/png";
  dataBase64: string;
}
export async function captureViewport(
  debuggee: chrome.debugger.Debuggee,
  format: "jpeg" | "png" = "jpeg",
): Promise<Capture> {
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await readViewport(debuggee, format);
    } catch (error) {
      failure = error;
      // One retry when the capture straddled a commit. A second miss is still stale.
      if (attempt === 1 || !(error instanceof Error) || error.message !== "STALE_REF") throw error;
    }
  }
  throw failure;
}

async function readViewport(
  debuggee: chrome.debugger.Debuggee,
  format: "jpeg" | "png" = "jpeg",
): Promise<Capture> {
  const metrics = (await send(debuggee, "Page.getLayoutMetrics", undefined, {
    label: "captureViewport",
  })) as {
    cssVisualViewport?: {
      clientWidth?: number;
      clientHeight?: number;
      pageX?: number;
      pageY?: number;
    };
  };
  await send(debuggee, "Page.enable", undefined, { label: "captureViewport" });
  const fingerprint = await viewportFingerprint(debuggee);
  const capture = (await send(
    debuggee,
    "Page.captureScreenshot",
    format === "png"
      ? { format: "png", captureBeyondViewport: false }
      : { format: "jpeg", quality: 60, captureBeyondViewport: false },
    { label: "captureViewport" },
  )) as { data?: string };
  const view = metrics.cssVisualViewport ?? {};
  const width = Math.floor(view.clientWidth ?? 0),
    height = Math.floor(view.clientHeight ?? 0);
  const maxBytes = format === "png" ? 4_000_000 : 1_500_000;
  if (!capture.data || width < 1 || height < 1 || capture.data.length > maxBytes)
    throw new Error("UNSUPPORTED");
  if ((await viewportFingerprint(debuggee)) !== fingerprint) throw new Error("STALE_REF");
  return {
    viewport: { width, height },
    scrollX: view.pageX ?? 0,
    scrollY: view.pageY ?? 0,
    fingerprint,
    mimeType: format === "png" ? "image/png" : "image/jpeg",
    dataBase64: capture.data,
  };
}

const interactiveRoles = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "option",
  "treeitem",
  "listbox",
  "menuitemcheckbox",
  "menuitemradio",
]);
interface Options {
  query?: string | undefined;
  interactive?: boolean | undefined;
  /** Keep every relevant node instead of the 180 most useful. */
  all?: boolean | undefined;
  /** Headings, landmarks and controls only; body text is left out. */
  summary?: boolean | undefined;
  /** Nodes the accessibility tree marks ignored (hidden from assistive tech). */
  includeHidden?: boolean | undefined;
  /** Leave out static text and paragraphs. */
  noText?: boolean | undefined;
  /** Only nodes at most this many levels below the root. */
  depth?: number | undefined;
  /** Short names and values, no state properties. */
  compact?: boolean | undefined;
  /** Drop nodes from the end until the observation fits. */
  maxBytes?: number | undefined;
  /** Only this ref's subtree (or, for an iframe ref, that frame's document). */
  root?: string | undefined;
}

const SUMMARY_ROLES = new Set([
  "heading",
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "tab",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "slider",
  "spinbutton",
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "complementary",
  "form",
  "search",
  "dialog",
  "alertdialog",
]);

function depthsOf(nodes: AxNode[]): Map<string, number> {
  const parents = new Map(
    nodes.filter((node) => node.nodeId).map((node) => [node.nodeId as string, node.parentId]),
  );
  const depths = new Map<string, number>();
  const depthOf = (id: string | undefined, seen = 0): number => {
    if (!id || seen > 200) return 0;
    const known = depths.get(id);
    if (known !== undefined) return known;
    const depth = 1 + depthOf(parents.get(id), seen + 1);
    depths.set(id, depth);
    return depth;
  };
  for (const node of nodes) if (node.nodeId) depthOf(node.nodeId);
  return depths;
}
export function filterVisibleTextNodes(nodes: AxNode[], visibleText: string): AxNode[] {
  const normalized = visibleText.replace(/\s+/g, " ").toLowerCase();
  return nodes.filter((node) => {
    if (!["statictext", "heading", "paragraph"].includes(textValue(node.role?.value).toLowerCase()))
      return true;
    const text = textValue(node.name?.value).replace(/\s+/g, " ").trim().toLowerCase();
    return !text || normalized.includes(text);
  });
}
function relevant(node: AxNode, options: Options, depth: number): boolean {
  const role = textValue(node.role?.value).toLowerCase();
  const name = textValue(node.name?.value).trim();
  if (node.backendDOMNodeId === undefined || !role) return false;
  if (node.ignored && options.includeHidden !== true) return false;
  if (options.depth !== undefined && depth > options.depth) return false;
  if (options.interactive && !interactiveRoles.has(role)) return false;
  const textRole = ["statictext", "paragraph", "inlinetextbox"].includes(role);
  if (options.noText && textRole) return false;
  if (options.summary && textRole) return false;
  if (options.summary && !SUMMARY_ROLES.has(role) && !interactiveRoles.has(role)) return false;
  if (!name && !interactiveRoles.has(role) && !SUMMARY_ROLES.has(role)) return false;
  if (["generic", "none", "presentation", "inlinetextbox"].includes(role)) return false;
  return !options.query || matchesQuery(`${role} ${name}`, options.query);
}
function priority(node: AxNode): number {
  if (booleanProperty(node, "focused").focused) return 0;
  const role = textValue(node.role?.value).toLowerCase();
  // An open popover's choices (autocomplete, a select menu) are what the next step picks from.
  if (["textbox", "searchbox", "combobox", "option"].includes(role)) return 1;
  if (role === "button") return 2;
  return interactiveRoles.has(role) ? 3 : 4;
}
// Where a node sits: main content first, then the rest, then header, navigation and sidebars,
// then the footer. Snapshots list (and keep) main content before page chrome.
const REGIONS: Record<string, number> = {
  main: 0,
  banner: 2,
  navigation: 2,
  complementary: 2,
  contentinfo: 3,
};
function regionsOf(nodes: AxNode[]): Map<AxNode, number> {
  const byId = new Map(
    nodes.flatMap((node) => (node.nodeId ? [[node.nodeId, node] as const] : [])),
  );
  const memo = new Map<string, number>();
  const inertMains = unusableMainIds(nodes);
  const region = (node: AxNode | undefined, depth: number): number => {
    if (!node || depth > 200) return 1;
    if (node.nodeId && memo.has(node.nodeId)) return memo.get(node.nodeId) ?? 1;
    const role = textValue(node.role?.value).toLowerCase();
    // A main behind an open dialog is ordinary content, not the first region.
    const own = role === "main" && node.nodeId && inertMains.has(node.nodeId) ? 1 : REGIONS[role];
    const value = own ?? region(node.parentId ? byId.get(node.parentId) : undefined, depth + 1);
    if (node.nodeId) memo.set(node.nodeId, value);
    return value;
  };
  return new Map(nodes.map((node) => [node, region(node, 0)]));
}
function selectionKey(node: AxNode, region: number): number {
  const rank = priority(node);
  return rank <= 1 ? rank : region * 5 + rank;
}
/** Puts a frame's nodes right after the iframe element that owns it; ownerless frames go last. */
function orderFrameNodes(nodes: AxNode[], rootFrame?: string): AxNode[] {
  const out: AxNode[] = [];
  const done = new Set<string>();
  const emit = (frameId: string | undefined, depth: number): void => {
    if (!frameId || done.has(frameId) || depth > 12) return;
    done.add(frameId);
    for (const node of nodes) {
      if (node.frameId !== frameId) continue;
      out.push(node);
      if (node.frameOwner) emit(node.frameOwner, depth + 1);
    }
  };
  emit(rootFrame, 0);
  for (const node of nodes) if (!out.includes(node)) out.push(node);
  return out;
}

export function createSemanticNodes(
  nodes: AxNode[],
  options: Options = {},
): { refs: Map<string, AxRef>; nodes: BrowserSemanticNode[]; truncated: boolean } {
  const rootFrame = nodes[0]?.frameId;
  const depths = depthsOf(nodes);
  const regions = regionsOf(nodes);
  const regionOf = (node: AxNode) => regions.get(node) ?? 1;
  const cap = options.summary ? 60 : options.all ? 800 : 180;
  const candidates = nodes
    .filter((node) => relevant(node, options, depthOfNode(node)))
    .map((node, index) => ({ node, index }))
    .sort((a, b) => regionOf(a.node) - regionOf(b.node) || a.index - b.index)
    .map(({ node }) => node);
  const selected = new Set(
    [...candidates]
      .sort((a, b) => selectionKey(a, regionOf(a)) - selectionKey(b, regionOf(b)))
      .slice(0, cap),
  );
  const ordered = orderFrameNodes(
    candidates.filter((node) => selected.has(node)),
    rootFrame,
  );
  const nested = nestedLabels(nodes);
  const labels = new Map<string, string>();
  const counters = new Map<string, number>();
  const refs = new Map<string, AxRef>();
  const compact: BrowserSemanticNode[] = [];
  for (const node of ordered) {
    const backendNodeId = node.backendDOMNodeId;
    if (backendNodeId === undefined) continue;
    const role = textValue(node.role?.value).slice(0, 80);
    const limit = options.compact ? 80 : 512;
    const own = textValue(node.name?.value).trim();
    const name = ((node.nodeId && nested.get(node.nodeId)) || own).slice(0, limit);
    const label =
      node.frameId && node.frameId !== rootFrame
        ? (labels.get(node.frameId) ?? `f${labels.size + 1}`)
        : undefined;
    if (label && !labels.has(node.frameId as string)) labels.set(node.frameId as string, label);
    const count = counters.get(label ?? "") ?? 0;
    counters.set(label ?? "", count + 1);
    const ref = `${label ? label + ":" : ""}e${count}`;
    refs.set(ref, {
      backendNodeId,
      role,
      name,
      ...(node.sessionId ? { sessionId: node.sessionId } : {}),
      ...(node.frameId ? { frameId: node.frameId } : {}),
    });
    compact.push({
      ref,
      backendNodeId,
      role,
      name,
      ...(label ? { frame: label } : {}),
      ...(node.ignored ? { hidden: true } : {}),
      ...(node.value ? { value: textValue(node.value.value).slice(0, limit) } : {}),
      ...(options.compact
        ? {}
        : {
            ...booleanProperty(node, "disabled"),
            ...booleanProperty(node, "checked"),
            ...booleanProperty(node, "focused"),
            ...booleanProperty(node, "expanded"),
            ...booleanProperty(node, "selected"),
            ...booleanProperty(node, "pressed"),
            ...(node.properties?.some((p) => p.name === "pressed" && p.value?.value === "mixed")
              ? { pressed: "mixed" as const }
              : {}),
            ...(node.properties?.some((p) => p.name === "checked" && p.value?.value === "mixed")
              ? { mixed: true }
              : {}),
          }),
    });
  }
  const listed = dropMirroredControls(compact);
  for (const [ref, ax] of refs)
    if (!listed.some((node) => node.backendNodeId === ax.backendNodeId)) refs.delete(ref);
  truncateToBudget(listed, options.maxBytes);
  return { refs, nodes: listed, truncated: candidates.length > listed.length };

  function depthOfNode(node: AxNode): number {
    return node.nodeId ? (depths.get(node.nodeId) ?? 0) : 0;
  }
}

const MIRRORED_ROLES = new Set(["button", "link"]);

/**
 * A same-page iframe often repeats the root document's chrome ("Open the transcript", "Stop").
 * Drop a non-root button or link when the root already has that role and name. A control that
 * exists only in the frame stays.
 */
function dropMirroredControls(nodes: BrowserSemanticNode[]): BrowserSemanticNode[] {
  const key = (node: BrowserSemanticNode) => `${node.role.toLowerCase()}|${node.name}`;
  const rootKeys = new Set(
    nodes.flatMap((node) =>
      node.frame || !MIRRORED_ROLES.has(node.role.toLowerCase()) ? [] : [key(node)],
    ),
  );
  if (!rootKeys.size) return nodes;
  return nodes.filter(
    (node) =>
      !node.frame || !MIRRORED_ROLES.has(node.role.toLowerCase()) || !rootKeys.has(key(node)),
  );
}

/** Drops nodes from the end until the observation fits a byte budget (never below ten). */
function truncateToBudget(nodes: BrowserSemanticNode[], maxBytes?: number): void {
  if (!maxBytes || maxBytes <= 0) return;
  while (nodes.length > 10 && JSON.stringify(nodes).length > maxBytes) nodes.pop();
}

export async function visiblePageText(debuggee: chrome.debugger.Debuggee): Promise<string> {
  const scan = await readPageScan(debuggee).catch(() => emptyScan());
  return scan.text;
}

const SCREENSHOT_MAX_AGE_MS = 60_000;
const refs = new Map<string, Map<string, AxRef>>();
const latestSnapshots = new Map<string, string>();
const screenshots = new Map<string, ScreenshotRef>();
export const browserObservationRefs = { refs, latestSnapshots };

type RevalidateTarget = (request: BrowserExecutorRequest, tabId: number) => Promise<void>;

/** The nodes under one observed ref, or an iframe ref's whole frame. */
function rootScope(
  nodes: AxNode[],
  target: BrowserTargetKey,
  ref: string,
  chatId: string | undefined,
): AxNode[] {
  const snapshotId = latestSnapshots.get(snapshotKey(chatId, target));
  const prior = snapshotId ? refs.get(snapshotId)?.get(ref) : undefined;
  if (!prior) throw new Error("STALE_REF");
  const root = nodes.find((node) => node.backendDOMNodeId === prior.backendNodeId);
  if (!root) throw new Error("STALE_REF");
  if (root.frameOwner) return nodes.filter((node) => node.frameId === root.frameOwner);
  const ids = new Set<string | undefined>([root.nodeId]);
  const pending = [root.nodeId];
  while (pending.length) {
    const parent = pending.pop();
    for (const node of nodes) {
      if (node.frameId !== root.frameId || !node.parentId || node.parentId !== parent) continue;
      if (node.nodeId) {
        ids.add(node.nodeId);
        pending.push(node.nodeId);
      }
    }
  }
  return nodes.filter((node) => node.frameId === root.frameId && ids.has(node.nodeId));
}

interface PageCapture {
  ax: AxNode[];
  text: string;
  clickables: ResolvedClickable[];
  offscreen: string[];
}

export async function observeSemantic(
  request: BrowserExecutorRequest,
  tab: chrome.tabs.Tab,
  revalidateTarget: RevalidateTarget,
): Promise<BrowserExecutorResult> {
  const target = targetForRequest(request);
  const current = currentInventoryTabs().find((item) => sameTarget(item.target, target));
  if (!current || current.documentEpoch !== request.expectedDocumentEpoch)
    throw new Error("TARGET_LOST");
  const captured = await withDebugger(target.tabId, (debuggee) =>
    collectPage(debuggee, request, target.tabId, revalidateTarget),
  );
  const scoped = await scopeAx(captured.ax, request, target);
  await revalidateTarget(request, target.tabId);
  return semanticResult(request, target, current, tab, scoped, captured);
}

async function collectPage(
  debuggee: chrome.debugger.Debuggee,
  request: BrowserExecutorRequest,
  tabId: number,
  revalidateTarget: RevalidateTarget,
): Promise<PageCapture> {
  await revalidateTarget(request, tabId);
  await settleBrowserPage(debuggee, 3000, 0);
  await revalidateTarget(request, tabId);
  const [all, scan, overlay, marked] = await Promise.all([
    getAxTree(debuggee),
    readPageScan(debuggee).catch(() => emptyScan()),
    overlayBackendIds(debuggee),
    markedOverlayIds(debuggee),
  ]);
  // Graft's own overlay is not the page: its nodes are left out of the state the agent reads.
  const ax = dropOwnOverlayNodes(
    all.filter((node) => {
      const id = node.backendDOMNodeId ?? -1;
      return !overlay.has(id) && !marked.has(id);
    }),
  );
  const clickables =
    ax.length > CLICKABLE_NODE_LIMIT
      ? []
      : await resolveClickables(debuggee, scan.clickables).catch(() => []);
  return { ax, text: scan.text, clickables, offscreen: scan.offscreen };
}

/** Subtrees under the opaque overlay marker: Graft UI that carries the attribute. */
async function markedOverlayIds(debuggee: chrome.debugger.Debuggee): Promise<Set<number>> {
  const ids = new Set<number>();
  const hosts = await queryNodes(debuggee, {
    by: "css",
    value: "[data-v-7f3a2c1e]",
  }).catch(() => [] as number[]);
  for (const backendNodeId of hosts) {
    const subtree = await subtreeBackendIds(debuggee, { backendNodeId }, "overlayIds").catch(
      () => new Set<number>(),
    );
    for (const id of subtree) ids.add(id);
    ids.add(backendNodeId);
  }
  return ids;
}

async function scopeAx(
  ax: AxNode[],
  request: BrowserExecutorRequest,
  target: BrowserTargetKey,
): Promise<AxNode[]> {
  const step = request.step.op === "observe" ? request.step : undefined;
  const rooted = step?.root ? rootScope(ax, target, step.root, request.chatId) : ax;
  if (!step?.selector) return rooted;
  const ids = await withDebugger(target.tabId, (debuggee) =>
    scopedBackendIds(debuggee, step.selector ?? ""),
  );
  return rooted.filter((node) => ids.has(node.backendDOMNodeId ?? -1));
}

async function semanticResult(
  request: BrowserExecutorRequest,
  target: BrowserTargetKey,
  current: { documentEpoch: number; url: string },
  tab: chrome.tabs.Tab,
  scoped: AxNode[],
  captured: PageCapture,
): Promise<BrowserExecutorResult> {
  const step = request.step.op === "observe" ? request.step : undefined;
  const options = step ?? {};
  const visible = filterVisibleTextNodes(scoped, captured.text);
  const semantic = createSemanticNodes(visible, options);
  attachClickables(semantic, captured.clickables, step?.query);
  const fullNodes = viewNodes(visible, options, semantic.nodes, step?.query);
  const pinKey = `${targetIdentity(target)}:${current.documentEpoch}`;
  const baseline = baselineFor(fullNodes, semantic.nodes, step);
  const delta = changedIds(pinKey, baseline, Boolean(step?.delta));
  rememberNodes(pinKey, baseline, Boolean(step?.pin) || Boolean(step?.delta));
  const snapshotId = crypto.randomUUID();
  const key = snapshotKey(request.chatId, target);
  for (const ref of semantic.refs.values()) ref.documentEpoch = current.documentEpoch;
  refs.set(snapshotId, semantic.refs);
  latestSnapshots.set(key, snapshotId);
  trimOldRefs(snapshotId);
  // Diffs are a property of the tab's document, not of a chat's refs.
  const diff = step?.diff
    ? compareTree(targetIdentity(target), current.documentEpoch, semantic.nodes)
    : undefined;
  const url = tab.url ?? current.url;
  const hints = await loadSnapshotHints(target.tabId, {
    ax: scoped,
    shown: fullNodes,
    url,
    clickables: clickableHits(semantic.nodes),
    offscreen: captured.offscreen,
    ...(tab.title ? { title: tab.title } : {}),
  });
  return BrowserExecutorResultSchema.parse({
    kind: "semantic",
    source: "website",
    trust: "untrusted",
    target,
    documentEpoch: current.documentEpoch,
    snapshotId,
    url,
    nodes: semantic.nodes,
    truncated: semantic.truncated,
    text: captured.text,
    view: viewOf(step, scoped, fullNodes, semantic, captured, url, tab.title, delta, hints),
    ...(diff ? { diff } : {}),
  });
}

function viewNodes(
  visible: AxNode[],
  options: Options,
  filtered: BrowserSemanticNode[],
  query: string | undefined,
): BrowserSemanticNode[] {
  if (!query) return filtered;
  return createSemanticNodes(visible, withoutQuery(options)).nodes;
}

function withoutQuery(options: Options): Options {
  const rest = { ...options };
  delete rest.query;
  return rest;
}

function baselineFor(
  fullNodes: readonly BrowserSemanticNode[],
  nodes: BrowserSemanticNode[],
  step:
    | { query?: string | undefined; pin?: boolean | undefined; delta?: boolean | undefined }
    | undefined,
): BrowserSemanticNode[] {
  if (!step?.query || (!step.pin && !step.delta)) return nodes;
  return fullNodes.concat(nodes.filter((node) => node.role === "clickable"));
}

function viewOf(
  step:
    | {
        query?: string | undefined;
        root?: string | undefined;
        selector?: string | undefined;
        budget?: number | undefined;
        expand?: ("nav" | "footer" | "all")[] | undefined;
        diff?: boolean | undefined;
      }
    | undefined,
  ax: readonly AxNode[],
  shown: readonly BrowserSemanticNode[],
  semantic: { nodes: BrowserSemanticNode[]; truncated: boolean },
  captured: PageCapture,
  url: string,
  title: string | undefined,
  delta: Set<number> | undefined,
  hints: ReadonlyMap<number, string>,
): string {
  return renderCaptured({
    ax,
    shown,
    url,
    clickables: clickableHits(semantic.nodes),
    offscreen: captured.offscreen,
    truncated: semantic.truncated,
    hints,
    ...(title ? { title } : {}),
    ...(step?.budget !== undefined ? { budget: step.budget } : {}),
    ...(step?.query ? { focus: step.query } : {}),
    ...(delta ? { delta } : {}),
    ...(step?.expand?.length ? { expand: step.expand } : {}),
    ...(scopeNote(step) ? { scopeNote: scopeNote(step) } : {}),
  });
}

/** The short "what this read excluded" note for a scoped state/observe call. */
function scopeNote(
  step:
    | { query?: string | undefined; root?: string | undefined; selector?: string | undefined }
    | undefined,
): string | undefined {
  if (!step) return undefined;
  if (step.selector) return `scoped to selector ${clipText(step.selector, 60)}`;
  if (step.root) return "scoped to a subtree";
  if (step.query) return `only lines matching ${clipText(step.query, 40)}`;
  return undefined;
}

function clipText(value: string, max: number): string {
  const text = `"${value.replace(/\s+/g, " ").slice(0, max)}"`;
  return value.length > max ? `${text.slice(0, -1)}…"` : text;
}

function clickableHits(nodes: readonly BrowserSemanticNode[]): CaptureTree["clickables"] {
  return nodes.flatMap((node) =>
    node.role === "clickable" && node.backendNodeId !== undefined
      ? [{ backendNodeId: node.backendNodeId, text: node.name }]
      : [],
  );
}

async function loadSnapshotHints(tabId: number, input: CaptureTree): Promise<Map<number, string>> {
  try {
    return await withDebugger(tabId, (debuggee) =>
      readControlHints(debuggee, capturedNodes(input)),
    );
  } catch {
    return new Map();
  }
}

async function readControlHints(
  debuggee: chrome.debugger.Debuggee,
  nodes: readonly TreeNode[],
): Promise<Map<number, string>> {
  const found = await Promise.all(
    hintTargets(nodes).map(async (node) => {
      const id = node.backendNodeId;
      if (id === undefined) return undefined;
      const text = await onNode<string>(debuggee, id, controlHint).catch(() => "");
      return typeof text === "string" && text.trim() ? ([id, text.trim()] as const) : undefined;
    }),
  );
  return new Map(found.flatMap((item) => (item ? [item] : [])));
}

export function compareTree(
  key: string,
  documentEpoch: number,
  nodes: readonly Record<string, unknown>[],
): { added: number[]; removed: number[]; changed: number[]; unchanged: number; reset?: boolean } {
  const next = new Map<number, string>();
  for (const node of nodes) {
    if (typeof node.backendNodeId !== "number") continue;
    next.set(
      node.backendNodeId,
      [
        node.role,
        node.name,
        node.value,
        node.disabled,
        node.checked,
        node.expanded,
        node.selected,
        node.pressed,
      ].join("|"),
    );
  }
  const previous = treeBaseline(key);
  if (!previous || previous.documentEpoch !== documentEpoch) {
    keepTreeBaseline(key, { documentEpoch, nodes: next });
    return { added: [...next.keys()], removed: [], changed: [], unchanged: 0, reset: true };
  }
  const added: number[] = [];
  const changed: number[] = [];
  let unchanged = 0;
  for (const [id, fingerprint] of next) {
    const before = previous.nodes.get(id);
    if (before === undefined) added.push(id);
    else if (before === fingerprint) unchanged++;
    else changed.push(id);
  }
  const removed = [...previous.nodes.keys()].filter((id) => !next.has(id));
  keepTreeBaseline(key, { documentEpoch, nodes: next });
  return { added, removed, changed, unchanged };
}

function targetForRequest(request: BrowserExecutorRequest): BrowserTargetKey {
  if (
    request.step.op === "listTabs" ||
    request.step.op === "openTab" ||
    request.step.op === "attachTab"
  )
    throw new Error("INVALID_TARGET");
  return request.step.target;
}

function trimOldRefs(snapshotId: string): void {
  for (const prior of refs.keys()) if (prior !== snapshotId && refs.size > 8) refs.delete(prior);
  for (const [key, id] of latestSnapshots) if (!refs.has(id)) latestSnapshots.delete(key);
}

export async function captureScreenshot(
  request: BrowserExecutorRequest,
  tab: chrome.tabs.Tab,
  revalidateTarget: RevalidateTarget,
): Promise<BrowserExecutorResult> {
  const target = targetForRequest(request);
  const format = request.step.op === "observe" ? (request.step.format ?? "jpeg") : "jpeg";
  const result = await withDebugger(target.tabId, async (debuggee) => {
    await revalidateTarget(request, target.tabId);
    const capture = await captureViewport(debuggee, format);
    await revalidateTarget(request, target.tabId);
    const screenshotId = crypto.randomUUID();
    const capturedAt = Date.now();
    screenshots.set(screenshotId, {
      target,
      epoch: request.expectedDocumentEpoch ?? -1,
      viewport: capture.viewport,
      capturedAt,
      fingerprint: capture.fingerprint,
      scrollX: capture.scrollX,
      scrollY: capture.scrollY,
    });
    while (screenshots.size > 8) screenshots.delete(screenshots.keys().next().value ?? "");
    return {
      kind: "screenshot" as const,
      source: "website" as const,
      trust: "untrusted" as const,
      target,
      documentEpoch: request.expectedDocumentEpoch ?? -1,
      screenshotId,
      url: tab.url ?? "",
      viewport: capture.viewport,
      capturedAt,
      mimeType: capture.mimeType,
      dataBase64: capture.dataBase64,
    };
  });
  return BrowserExecutorResultSchema.parse(result);
}

export function screenshotPoint(
  id: string,
  target: BrowserTargetKey,
  epoch: number,
): ScreenshotRef {
  const screenshot = screenshots.get(id);
  if (
    !screenshot ||
    !sameTarget(screenshot.target, target) ||
    screenshot.epoch !== epoch ||
    Date.now() - screenshot.capturedAt > SCREENSHOT_MAX_AGE_MS
  )
    throw new Error("STALE_REF");
  return screenshot;
}
