// Generalized feed-drain recipes: a resumable drain over any cursor- or offset-paginated feed,
// plus detection for the virtualized (windowed) lists those feeds render in. Site-agnostic by
// design: the caller supplies one page fetcher (a mapped operation, a recipe host call, or a raw
// API client) and a stable-id reader, and gets back deduplicated items, a checkpoint it can
// resume from after a crash, a stop-on-known-id cutoff for incremental drains, a hard guard
// against a cursor that stops advancing, and an optional repair sweep over known gaps.
//
// The request handed to the fetcher carries both spellings (`cursor` and `offset`); a fetcher
// uses whichever its API speaks. A page answers with items plus whichever advance it offers --
// `nextCursor`, `nextOffset`, `hasMore`, or `total` -- and the drain derives the rest.

export interface FeedDrainRequest {
  /** Opaque cursor for the next page (cursor-style feeds); undefined on the first page. */
  cursor?: string;
  /** Zero-based offset for the next page (offset-style feeds); 0 on the first page. */
  offset?: number;
}

export interface FeedPage<T> {
  items: readonly T[];
  /** Cursor for the next page, or null/undefined when there is none. */
  nextCursor?: string | null;
  /** Offset for the next page; derived from the item count when absent. */
  nextOffset?: number | null;
  /** False ends the drain even when a next pointer is present. */
  hasMore?: boolean;
  /** Total rows the feed claims to hold (offset feeds). */
  total?: number;
}

export type FeedPageFetcher<T> = (request: FeedDrainRequest) => Promise<FeedPage<T>>;

/** Where a drain stopped, so a caller can tell a finished feed from a capped one. */
export type FeedDrainStopReason =
  "exhausted" | "known-id" | "max-pages" | "max-items" | "empty-page";

/** A resumable position: pass it back as `resume` and the drain continues where it left off. */
export interface FeedDrainCheckpoint {
  cursor?: string;
  offset?: number;
  /** Every id seen so far (known, resumed and collected), in first-seen order. */
  seenIds: string[];
  pages: number;
  updatedAt: string;
}

export interface FeedDrainResult<T> {
  items: T[];
  checkpoint: FeedDrainCheckpoint;
  /** Pages fetched by the main drain (repair pages are counted separately). */
  pages: number;
  stoppedReason: FeedDrainStopReason;
  /** Items only the repair sweep found; also present at the end of `items`. */
  repairedItems: T[];
  repairPages: number;
}

export type FeedDrainEvent =
  | { type: "page"; page: number; cursor?: string; offset?: number; count: number }
  | { type: "checkpoint"; checkpoint: FeedDrainCheckpoint }
  | { type: "stopped"; reason: FeedDrainStopReason; pages: number }
  | { type: "repeated-cursor"; cursor?: string; offset?: number; page: number }
  | { type: "repair-page"; page: number; cursor?: string; offset?: number; count: number };

export interface FeedRepairGap {
  /** Re-scan from this cursor (the boundary before the gap). */
  cursor?: string;
  /** Re-scan from this offset instead of a cursor. */
  offset?: number;
  /** Stop when this already-known id is reached again; it is not included. */
  untilId?: string;
  maxPages?: number;
}

export interface DrainFeedOptions<T> {
  fetchPage: FeedPageFetcher<T>;
  /** The stable id every item carries; the drain dedupes and stops by it. */
  idOf: (item: T) => string;
  /** Ids archived before this drain: reaching one stops the drain (incremental cutoff). */
  knownIds?: Iterable<string>;
  /** A checkpoint from an earlier drain: resumes at its cursor/offset with its seen set. */
  resume?: FeedDrainCheckpoint;
  /** "cursor" and "offset" name the feed's style; "auto" (default) infers it per page. */
  mode?: "cursor" | "offset" | "auto";
  maxPages?: number;
  maxItems?: number;
  /** Gaps to re-scan after the main drain (repair sweep), each bounded by its own maxPages. */
  repair?: readonly FeedRepairGap[];
  onCheckpoint?: (checkpoint: FeedDrainCheckpoint) => void | Promise<void>;
  onEvent?: (event: FeedDrainEvent) => void;
  now?: () => number;
}

export interface RepairSweepResult<T> {
  items: T[];
  pages: number;
  stoppedReason: FeedDrainStopReason;
}

/**
 * The feed answered with a cursor (or offset) that does not advance, or one already used: the
 * next fetch would return the same page forever. The drain stops at once instead of looping;
 * `partial` carries everything collected, and `items` inside it is safe to keep or checkpoint.
 */
export class RepeatedCursorError<T = unknown> extends Error {
  readonly code = "FEED_DRAIN_REPEATED_CURSOR";
  readonly partial?: FeedDrainResult<T>;

  constructor(
    message: string,
    readonly items: T[] = [],
    readonly cursor?: string,
    readonly offset?: number,
    partial?: FeedDrainResult<T>,
  ) {
    super(message);
    this.name = "RepeatedCursorError";
    this.partial = partial;
  }
}

/* ------------------------------------------------------------------ virtualized lists */

export interface VirtualListRowSnapshot {
  /** Stable record id this rendered row currently shows. */
  id?: string;
  /** Framework key for the row element, when it has one. */
  key?: string;
  /** DOM node identity, when the introspection can report it (recycling evidence). */
  nodeId?: string;
  top?: number;
  height?: number;
}

export interface VirtualScrollContainerSnapshot {
  selector?: string;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  /** Rows currently in the DOM. */
  childCount?: number;
  /** Rows the feed claims to hold in total, when known. */
  totalCount?: number;
  overflowY?: string;
  role?: string;
}

export interface VirtualListSnapshot {
  containers?: readonly VirtualScrollContainerSnapshot[];
  rows?: readonly VirtualListRowSnapshot[];
  /** The page loads more rows through an IntersectionObserver. */
  intersectionObserver?: boolean;
  /** The page itself reports windowed rendering. */
  windowedRendering?: boolean;
}

export interface VirtualListDetection {
  virtualized: boolean;
  container?: VirtualScrollContainerSnapshot;
  reasons: string[];
  /** DOM nodes that showed one record and then another (row recycling). */
  recycledNodeIds: string[];
  estimatedTotalRows?: number;
  renderedRows: number;
}

/**
 * Reads a scroll-container/list introspection (one snapshot, or several taken while scrolling)
 * and says whether the list is virtualized: only a window of rows is in the DOM while the
 * scrollable content is far taller than that window explains. A tall page that renders every
 * row is not virtualized. Several snapshots add recycling evidence: the same DOM node showing
 * different stable ids at different scroll positions.
 */
export function detectVirtualizedList(
  input: VirtualListSnapshot | readonly VirtualListSnapshot[],
): VirtualListDetection {
  const snapshots = snapshotList(input);
  const last = snapshots[snapshots.length - 1] ?? {};
  const container = bestContainer(last);
  const rows = last.rows ?? [];
  const recycled = recycledNodeIds(snapshots);
  const estimated = estimatedRows(container, rows);
  const reasons = detectionReasons(last, container, rows, estimated, recycled);
  return {
    virtualized: isScrollable(container) && windowedSignal(last, reasons),
    ...(container ? { container } : {}),
    reasons,
    recycledNodeIds: recycled,
    ...(estimated !== undefined ? { estimatedTotalRows: estimated } : {}),
    renderedRows: rows.length || container?.childCount || 0,
  };
}

function snapshotList(
  input: VirtualListSnapshot | readonly VirtualListSnapshot[],
): readonly VirtualListSnapshot[] {
  return Array.isArray(input) ? input : [input as VirtualListSnapshot];
}

/** Windowing evidence beyond mere scrollability: a partial window, recycling, or the page's own flags. */
function windowedSignal(snapshot: VirtualListSnapshot, reasons: readonly string[]): boolean {
  const partial = reasons.includes("partial-window");
  return (
    partial ||
    reasons.includes("recycled-rows") ||
    snapshot.windowedRendering === true ||
    (snapshot.intersectionObserver === true && partial)
  );
}

function bestContainer(snapshot: VirtualListSnapshot): VirtualScrollContainerSnapshot | undefined {
  const containers = snapshot.containers ?? [];
  return containers.reduce<VirtualScrollContainerSnapshot | undefined>(
    (best, candidate) => (scrollRatio(candidate) > scrollRatio(best) ? candidate : best),
    undefined,
  );
}

function scrollRatio(container: VirtualScrollContainerSnapshot | undefined): number {
  if (!container?.scrollHeight || !container.clientHeight) return 0;
  return container.scrollHeight / container.clientHeight;
}

function isScrollable(container: VirtualScrollContainerSnapshot | undefined): boolean {
  if (!container) return false;
  if (container.scrollHeight !== undefined && container.clientHeight !== undefined)
    return container.scrollHeight > container.clientHeight;
  return /auto|scroll|overlay/i.test(container.overflowY ?? "");
}

function estimatedRows(
  container: VirtualScrollContainerSnapshot | undefined,
  rows: readonly VirtualListRowSnapshot[],
): number | undefined {
  if (container?.totalCount !== undefined) return container.totalCount;
  const heights = rows.flatMap((row) => (row.height && row.height > 0 ? [row.height] : []));
  if (!container?.scrollHeight || !heights.length) return undefined;
  const average = heights.reduce((sum, height) => sum + height, 0) / heights.length;
  return average > 0 ? Math.round(container.scrollHeight / average) : undefined;
}

function detectionReasons(
  snapshot: VirtualListSnapshot,
  container: VirtualScrollContainerSnapshot | undefined,
  rows: readonly VirtualListRowSnapshot[],
  estimated: number | undefined,
  recycled: string[],
): string[] {
  return [
    ...containerReasons(container),
    ...windowReasons(snapshot, container, rows, estimated),
    ...(recycled.length ? ["recycled-rows"] : []),
    ...(hasStableRowKeys(rows) ? ["stable-row-keys"] : []),
  ];
}

function containerReasons(container: VirtualScrollContainerSnapshot | undefined): string[] {
  const reasons: string[] = [];
  if (isScrollable(container)) reasons.push("scroll-container");
  if (/auto|scroll|overlay/i.test(container?.overflowY ?? "")) reasons.push("overflow-scroll");
  return reasons;
}

function windowReasons(
  snapshot: VirtualListSnapshot,
  container: VirtualScrollContainerSnapshot | undefined,
  rows: readonly VirtualListRowSnapshot[],
  estimated: number | undefined,
): string[] {
  const reasons: string[] = [];
  const rendered = rows.length || container?.childCount || 0;
  if (estimated !== undefined && rendered > 0 && estimated > rendered * 1.5)
    reasons.push("partial-window");
  if (snapshot.windowedRendering === true) reasons.push("windowed-rendering");
  if (snapshot.intersectionObserver === true) reasons.push("intersection-observer");
  return reasons;
}

function hasStableRowKeys(rows: readonly VirtualListRowSnapshot[]): boolean {
  return rows.length > 0 && rows.every((row) => row.key !== undefined || row.id !== undefined);
}

function recycledNodeIds(snapshots: readonly VirtualListSnapshot[]): string[] {
  const byNode = new Map<string, Set<string>>();
  for (const snapshot of snapshots)
    for (const row of snapshot.rows ?? []) {
      if (!row.nodeId || !row.id) continue;
      const ids = byNode.get(row.nodeId) ?? new Set<string>();
      ids.add(row.id);
      byNode.set(row.nodeId, ids);
    }
  return [...byNode.entries()].filter(([, ids]) => ids.size > 1).map(([node]) => node);
}

/* ------------------------------------------------------------------------- the drain */

interface SeenTracker {
  seen: Set<string>;
  seenOrder: string[];
}

interface CoreState<T> extends SeenTracker {
  collected: T[];
  usedCursors: Set<string>;
  usedOffsets: Set<number>;
  pages: number;
}

interface CoreOptions<T> {
  fetchPage: FeedPageFetcher<T>;
  idOf: (item: T) => string;
  stopIds: Set<string>;
  mode: "cursor" | "offset" | "auto";
  maxPages: number;
  maxItems: number;
  startCursor?: string;
  startOffset?: number;
  initialSeen?: Iterable<string>;
  onEvent?: (event: FeedDrainEvent) => void;
  onCheckpoint?: (checkpoint: FeedDrainCheckpoint) => void | Promise<void>;
  now?: () => number;
  repair?: boolean;
}

/** Drains a feed to exhaustion, a known id, or a cap. Resumable via the returned checkpoint. */
export async function drainFeed<T>(options: DrainFeedOptions<T>): Promise<FeedDrainResult<T>> {
  const now = options.now ?? Date.now;
  const tracker = trackerFromResume(options.resume);
  const known = new Set(options.knownIds ?? []);
  const core = await runCore<T>({
    fetchPage: options.fetchPage,
    idOf: options.idOf,
    stopIds: known,
    mode: options.mode ?? "auto",
    maxPages: options.maxPages ?? 50,
    maxItems: options.maxItems ?? Infinity,
    startCursor: options.resume?.cursor,
    startOffset: options.resume?.offset,
    initialSeen: tracker.seenOrder,
    onEvent: options.onEvent,
    onCheckpoint: options.onCheckpoint,
    now,
  });
  tracker.seen = core.state.seen;
  tracker.seenOrder = core.state.seenOrder;
  const repaired = await repairGaps(options, tracker, known, now);
  const result: FeedDrainResult<T> = {
    items: [...core.items, ...repaired.items],
    checkpoint: checkpointOf(core.next, tracker, core.state.pages, now),
    pages: core.state.pages,
    stoppedReason: core.stoppedReason,
    repairedItems: repaired.items,
    repairPages: repaired.pages,
  };
  options.onEvent?.({ type: "stopped", reason: result.stoppedReason, pages: result.pages });
  return result;
}

/** Runs every requested repair gap, remembering the ids it fills so the checkpoint stays exact. */
async function repairGaps<T>(
  options: DrainFeedOptions<T>,
  tracker: SeenTracker,
  known: ReadonlySet<string>,
  now: () => number,
): Promise<{ items: T[]; pages: number }> {
  const items: T[] = [];
  let pages = 0;
  for (const gap of options.repair ?? []) {
    const repaired = await repairFeedSweep<T>({
      fetchPage: options.fetchPage,
      idOf: options.idOf,
      gap,
      alreadySeen: tracker.seen,
      stopIds: known,
      mode: options.mode ?? "auto",
      onEvent: options.onEvent,
      now,
    });
    for (const item of repaired.items) {
      const id = options.idOf(item);
      if (tracker.seen.has(id)) continue;
      remember(tracker, id);
      items.push(item);
    }
    pages += repaired.pages;
  }
  return { items, pages };
}

/**
 * Re-scans one gap: fetches from the gap's cursor/offset, keeps only ids not already seen, and
 * stops at the gap's `untilId` (or any caller-supplied stop id). Bounded like the main drain.
 */
export async function repairFeedSweep<T>(options: {
  fetchPage: FeedPageFetcher<T>;
  idOf: (item: T) => string;
  gap: FeedRepairGap;
  alreadySeen?: Iterable<string>;
  stopIds?: Iterable<string>;
  mode?: "cursor" | "offset" | "auto";
  maxPages?: number;
  maxItems?: number;
  onEvent?: (event: FeedDrainEvent) => void;
  now?: () => number;
}): Promise<RepairSweepResult<T>> {
  const stopIds = new Set(options.stopIds ?? []);
  if (options.gap.untilId !== undefined) stopIds.add(options.gap.untilId);
  const core = await runCore<T>({
    fetchPage: options.fetchPage,
    idOf: options.idOf,
    stopIds,
    mode: options.mode ?? "auto",
    maxPages: options.gap.maxPages ?? options.maxPages ?? 20,
    maxItems: options.maxItems ?? Infinity,
    startCursor: options.gap.cursor,
    startOffset: options.gap.offset,
    initialSeen: options.alreadySeen,
    onEvent: options.onEvent,
    now: options.now,
    repair: true,
  });
  return { items: core.items, pages: core.state.pages, stoppedReason: core.stoppedReason };
}

function trackerFromResume(resume: FeedDrainCheckpoint | undefined): SeenTracker {
  const seenOrder = [...(resume?.seenIds ?? [])];
  return { seen: new Set(seenOrder), seenOrder };
}

function newState<T>(seenIds: Iterable<string> | undefined): CoreState<T> {
  const seenOrder = [...(seenIds ?? [])];
  return {
    collected: [],
    seen: new Set(seenOrder),
    seenOrder,
    usedCursors: new Set(),
    usedOffsets: new Set(),
    pages: 0,
  };
}

function remember(state: SeenTracker, id: string): void {
  if (state.seen.has(id)) return;
  state.seen.add(id);
  state.seenOrder.push(id);
}

function checkpointOf(
  next: FeedDrainRequest,
  state: SeenTracker,
  pages: number,
  now: () => number,
): FeedDrainCheckpoint {
  return {
    ...(next.cursor !== undefined ? { cursor: next.cursor } : {}),
    ...(next.offset !== undefined ? { offset: next.offset } : {}),
    seenIds: [...state.seenOrder],
    pages,
    updatedAt: new Date(now()).toISOString(),
  };
}

interface CoreOutcome<T> {
  items: T[];
  state: CoreState<T>;
  stoppedReason: FeedDrainStopReason;
  next: FeedDrainRequest;
}

async function runCore<T>(options: CoreOptions<T>): Promise<CoreOutcome<T>> {
  const state: CoreState<T> = newState(options.initialSeen);
  let request: FeedDrainRequest = {
    ...(options.startCursor !== undefined ? { cursor: options.startCursor } : {}),
    offset: options.startOffset ?? 0,
  };
  let stoppedReason: FeedDrainStopReason = "exhausted";
  let finished = false;
  while (state.pages < options.maxPages) {
    const page = await options.fetchPage({ ...request });
    state.pages += 1;
    rememberCursors(state, request);
    const taken = takeItems(page.items, options, state);
    state.collected.push(...taken.items);
    emitPage(options, state.pages, request, page.items.length);
    if (taken.stoppedReason) {
      stoppedReason = taken.stoppedReason;
      break;
    }
    if (state.collected.length >= options.maxItems) {
      stoppedReason = "max-items";
      break;
    }
    if (!page.items.length) {
      stoppedReason = "empty-page";
      break;
    }
    const next = nextRequest(page, request, options.mode);
    if (!next) {
      finished = true;
      break;
    }
    guardAdvance(next, request, state, options, state.collected);
    request = next;
    await emitCheckpoint(options, state, request);
  }
  if (!finished && state.pages >= options.maxPages) stoppedReason = "max-pages";
  return { items: state.collected, state, stoppedReason, next: request };
}

function rememberCursors<T>(state: CoreState<T>, request: FeedDrainRequest): void {
  if (request.cursor !== undefined) state.usedCursors.add(request.cursor);
  if (request.offset !== undefined) state.usedOffsets.add(request.offset);
}

interface TakenItems<T> {
  items: T[];
  stoppedReason?: FeedDrainStopReason;
}

/** Keeps new items up to a stop id (excluded, with the rest of its page) or the item cap. */
function takeItems<T>(
  raw: readonly T[],
  options: CoreOptions<T>,
  state: CoreState<T>,
): TakenItems<T> {
  const items: T[] = [];
  for (const item of raw) {
    const id = options.idOf(item);
    if (options.stopIds.has(id)) return { items, stoppedReason: "known-id" };
    if (state.seen.has(id)) continue;
    if (state.collected.length + items.length >= options.maxItems)
      return { items, stoppedReason: "max-items" };
    remember(state, id);
    items.push(item);
  }
  return { items };
}

function emitPage<T>(
  options: CoreOptions<T>,
  page: number,
  request: FeedDrainRequest,
  count: number,
): void {
  if (options.repair)
    options.onEvent?.({ type: "repair-page", page, ...requestFields(request), count });
  else options.onEvent?.({ type: "page", page, ...requestFields(request), count });
}

function requestFields(request: FeedDrainRequest): { cursor?: string; offset?: number } {
  return {
    ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
    ...(request.offset !== undefined ? { offset: request.offset } : {}),
  };
}

async function emitCheckpoint<T>(
  options: CoreOptions<T>,
  state: CoreState<T>,
  next: FeedDrainRequest,
): Promise<void> {
  if (!options.onCheckpoint) return;
  const checkpoint = checkpointOf(next, state, state.pages, options.now ?? Date.now);
  await options.onCheckpoint(checkpoint);
  options.onEvent?.({ type: "checkpoint", checkpoint });
}

/** The request for the following page, or undefined when the feed is exhausted. */
function nextRequest<T>(
  page: FeedPage<T>,
  request: FeedDrainRequest,
  mode: "cursor" | "offset" | "auto",
): FeedDrainRequest | undefined {
  if (page.hasMore === false) return undefined;
  if (page.nextCursor) return { cursor: page.nextCursor, offset: request.offset };
  if (mode !== "cursor" && page.nextOffset !== undefined && page.nextOffset !== null)
    return { offset: page.nextOffset };
  if (mode === "offset") return derivedOffset(page, request);
  if (mode === "auto" && page.nextOffset !== undefined && page.nextOffset !== null)
    return { offset: page.nextOffset };
  if (page.hasMore === true && page.nextOffset === undefined) return derivedOffset(page, request);
  return undefined;
}

function derivedOffset<T>(
  page: FeedPage<T>,
  request: FeedDrainRequest,
): FeedDrainRequest | undefined {
  const offset = (request.offset ?? 0) + page.items.length;
  if (page.total !== undefined && offset >= page.total) return undefined;
  return page.items.length ? { offset } : undefined;
}

/** A non-advancing or already-used advance is a typed stop, never a silent loop. */
function guardAdvance<T>(
  next: FeedDrainRequest,
  current: FeedDrainRequest,
  state: CoreState<T>,
  options: CoreOptions<T>,
  collected: T[],
): void {
  if (!repeatedAdvance(next, current, state)) return;
  options.onEvent?.({
    type: "repeated-cursor",
    ...(next.cursor !== undefined ? { cursor: next.cursor } : {}),
    ...(next.offset !== undefined ? { offset: next.offset } : {}),
    page: state.pages,
  });
  const what =
    next.cursor !== undefined ? `cursor ${JSON.stringify(next.cursor)}` : `offset ${next.offset}`;
  throw new RepeatedCursorError<T>(
    `FEED_DRAIN_REPEATED_CURSOR: the feed did not advance (${what} on page ${state.pages}); ` +
      `stopping with ${collected.length} items rather than fetching the same page again`,
    [...collected],
    next.cursor,
    next.offset,
  );
}

function repeatedAdvance<T>(
  next: FeedDrainRequest,
  current: FeedDrainRequest,
  state: CoreState<T>,
): boolean {
  return repeatedCursor(next, current, state) || repeatedOffset(next, current, state);
}

function repeatedCursor<T>(
  next: FeedDrainRequest,
  current: FeedDrainRequest,
  state: CoreState<T>,
): boolean {
  return (
    next.cursor !== undefined &&
    (next.cursor === current.cursor || state.usedCursors.has(next.cursor))
  );
}

function repeatedOffset<T>(
  next: FeedDrainRequest,
  current: FeedDrainRequest,
  state: CoreState<T>,
): boolean {
  return (
    next.cursor === undefined &&
    next.offset !== undefined &&
    (next.offset <= (current.offset ?? 0) || state.usedOffsets.has(next.offset))
  );
}
