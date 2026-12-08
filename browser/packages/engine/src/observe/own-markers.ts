// Graft's own overlays on a page are not the page. They used to be found by an attribute every
// injected node carried; an attribute is the one thing a hostile page can read. Nodes the engine
// itself creates are now marked on the element object (a Symbol-keyed property, which is not in
// the DOM) and remembered here by backend id, so exclusion works without an attribute. The
// extension's long-lived cursor overlay keeps the single opaque legacy marker, which this module
// also names, so only one place in the engine knows its spelling.

/** Symbol-keyed marker for an overlay node the engine painted. Never a DOM attribute. */
export const OWN_NODE_MARKER = Symbol.for("graft.own.node");
/** Symbol-keyed list on `window` holding the engine's current overlay hosts, for cleanup. */
export const OWN_REGISTRY_KEY = Symbol.for("graft.own.registry");
/**
 * The one opaque attribute older overlays carry (it reads as a framework's scoped-style marker).
 * New engine overlays do not set it; readers still accept it for the extension's cursor host.
 */
export const LEGACY_OVERLAY_ATTR = "data-v-7f3a2c1e";

export type OwnOverlayKind = "labels" | "annotate" | "ask" | "cursor";

/** Backend ids of overlay hosts the engine painted in this tab, so state can leave them out. */
const hosts = new Map<number, Set<number>>();

export function registerOwnHost(tabId: number, backendNodeId: number): void {
  const ids = hosts.get(tabId) ?? new Set<number>();
  ids.add(backendNodeId);
  hosts.set(tabId, ids);
}

export function ownHosts(tabId: number | undefined): ReadonlySet<number> {
  return (tabId === undefined ? undefined : hosts.get(tabId)) ?? new Set<number>();
}

export function forgetOwnHosts(tabId: number): void {
  hosts.delete(tabId);
}

/**
 * Page-side search for engine overlay hosts, serialised into an evaluate: full-viewport fixed
 * layers that ignore the pointer and sit above everything (`z-index` at the 32-bit maximum).
 * Returns an array of elements, so the caller can describe each one's backend id.
 */
export function ownOverlayHostsExpression(): string {
  return `(${function (): Element[] {
    const found: Element[] = [];
    const roots = [document.documentElement, document.body];
    for (const root of roots) {
      if (!root) continue;
      for (const element of root.children) {
        const style = (element as HTMLElement).style;
        if (!style || style.position !== "fixed" || style.pointerEvents !== "none") continue;
        const z = Number(style.zIndex);
        if (!Number.isFinite(z) || z < 2147483640) continue;
        found.push(element);
      }
    }
    return found;
  }.toString()})()`;
}

/** Test seam: how many tabs have registered overlay hosts. */
export function ownHostTabs(): number {
  return hosts.size;
}
