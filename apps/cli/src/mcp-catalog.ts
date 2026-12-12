import { catalogFingerprint, loadCatalog, type CatalogTool } from "./catalog.js";

// The mapped-site catalog behind catalog_search: loaded from disk at startup, refreshed on
// demand by the calls that read it, and polled only slowly in the background to notice a new
// site for `tools/list_changed`. Polling every few seconds re-read and re-hashed every site's
// files around the clock — with a large registry that alone burned a large share of a core at
// idle — so the background poll is a minute, and a stale catalog is refreshed by the next call
// that needs it instead of by a timer.

type Json = Record<string, unknown>;

interface CatalogState {
  tools: CatalogTool[];
  fingerprint: string;
  primed: boolean;
  loadedAt: number;
}

const initialState = (): CatalogState => ({
  tools: [],
  fingerprint: "",
  primed: false,
  loadedAt: 0,
});
/** A catalog older than this is refreshed by the next call that reads it, not by a timer. */
const CATALOG_STALE_MS = 30_000;
const CATALOG_READY_MS = 10_000;

let catalogState: CatalogState = initialState();
let catalogPriming: Promise<unknown> | undefined;
let surfaceOf: () => string = () => "code";
let notifySend: (message: Json) => void = () => undefined;

/** Points the catalog at this server's surface and notification channel; resets its state. */
export function bindCatalog(surface: () => string, notify: (message: Json) => void): void {
  surfaceOf = surface;
  notifySend = notify;
  catalogState = initialState();
  catalogPriming = undefined;
}

/** The catalog as last loaded; callers that need it fresh await refreshCatalogIfStale first. */
export function catalogTools(): readonly CatalogTool[] {
  return catalogState.tools;
}

/** Starts the slow background poll (env-tunable); returns its stop. */
export function watchCatalog(): () => void {
  const ms = Number(process.env.GRAFT_CATALOG_POLL_MS ?? 60_000);
  const interval = Number.isFinite(ms) && ms >= 50 ? ms : 60_000;
  const timer = setInterval(() => void refreshCatalog(true).catch(() => undefined), interval);
  timer.unref();
  return () => clearInterval(timer);
}

/** Reloads the catalog from disk; a changed fingerprint on the full surface notifies the client. */
export async function refreshCatalog(notify: boolean): Promise<CatalogTool[]> {
  const next = await loadCatalog();
  const fingerprint = catalogFingerprint(next);
  // The code surfaces are fixed: a new mapped site is found through catalog_search, not a new tool.
  if (
    surfaceOf() === "full" &&
    notify &&
    catalogState.primed &&
    fingerprint !== catalogState.fingerprint
  )
    notifySend({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  catalogState = { tools: next, fingerprint, primed: true, loadedAt: Date.now() };
  return next;
}

/** The catalog, reloaded first when it is missing or older than CATALOG_STALE_MS. */
export async function refreshCatalogIfStale(): Promise<void> {
  if (catalogState.primed && Date.now() - catalogState.loadedAt < CATALOG_STALE_MS) return;
  catalogPriming ??= refreshCatalog(false).finally(() => (catalogPriming = undefined));
  await catalogPriming.catch(() => undefined);
}

/** Waits (bounded) for the first catalog load, so a call right after initialize finds its tool. */
export async function catalogReady(): Promise<void> {
  if (catalogState.primed) {
    await refreshCatalogIfStale();
    return;
  }
  catalogPriming ??= refreshCatalog(false).finally(() => (catalogPriming = undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    catalogPriming.catch(() => undefined),
    new Promise((resolve) => (timer = setTimeout(resolve, CATALOG_READY_MS))),
  ]);
  clearTimeout(timer);
}
