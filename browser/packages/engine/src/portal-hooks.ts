// Opt-in observation points for local scripts and extensions. Everything here is synchronous and
// cheap when nobody listens: the runtime emits, a listener that throws is contained, and the
// browser keeps working. The three events cover the portal cases: a navigation about to start
// (route it, log it), a response that arrived (inspect its type and headers), and a bot check that
// was detected (pause, hand off, or record it).
import type { SoftBlock } from "./portal-challenge.js";

export interface BeforeNavigateEvent {
  tabId: number;
  url: string;
  frameId?: number;
  timeStamp?: number;
}

export interface NetworkResponseEvent {
  tabId?: number;
  url: string;
  status: number;
  mimeType?: string;
  contentType?: string;
  /** Header names are lower case; values are as the site sent them. */
  headers?: Record<string, string>;
  fromCache?: boolean;
  /** The proxy, if this browser launched with one. */
  proxy?: string;
}

export interface ChallengeDetectedEvent {
  tabId?: number;
  url?: string;
  /** The vendors the page or the response named (cloudflare, akamai, f5, ...). */
  vendors: string[];
  /** The page probe said this is an interstitial, not a site that merely runs a vendor. */
  challenge?: boolean;
  /** The structured block, when a response classifier named one. */
  block?: SoftBlock;
  /** Where it was found: a page probe, a fetch answer, or a download check. */
  source: "page" | "fetch" | "download";
}

export type PortalHookName = "onBeforeNavigate" | "onNetworkResponse" | "onChallengeDetected";

export interface PortalHookHandlers {
  onBeforeNavigate?: (event: BeforeNavigateEvent) => void;
  onNetworkResponse?: (event: NetworkResponseEvent) => void;
  onChallengeDetected?: (event: ChallengeDetectedEvent) => void;
}

export type Unsubscribe = () => void;

const NAMES: PortalHookName[] = ["onBeforeNavigate", "onNetworkResponse", "onChallengeDetected"];

/**
 * A tiny typed event hub. One instance lives in the engine (`portalHooks`); tests and local
 * integrations may make their own. Listeners are called in subscription order.
 */
export class PortalHooks {
  private readonly listeners = new Map<PortalHookName, Set<(event: never) => void>>();

  /** Subscribe to one event; the returned function removes it. */
  on<K extends PortalHookName>(name: K, handler: NonNullable<PortalHookHandlers[K]>): Unsubscribe {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(handler as (event: never) => void);
    return () => this.off(name, handler);
  }

  off<K extends PortalHookName>(name: K, handler: NonNullable<PortalHookHandlers[K]>): void {
    this.listeners.get(name)?.delete(handler as (event: never) => void);
  }

  /** `on("onBeforeNavigate", ...)`, named for the event a caller subscribes to. */
  onBeforeNavigate(handler: (event: BeforeNavigateEvent) => void): Unsubscribe {
    return this.on("onBeforeNavigate", handler);
  }

  onNetworkResponse(handler: (event: NetworkResponseEvent) => void): Unsubscribe {
    return this.on("onNetworkResponse", handler);
  }

  onChallengeDetected(handler: (event: ChallengeDetectedEvent) => void): Unsubscribe {
    return this.on("onChallengeDetected", handler);
  }

  /** Subscribe to all three with one object; returns one function that removes all of them. */
  use(handlers: PortalHookHandlers): Unsubscribe {
    const stops: Unsubscribe[] = [];
    for (const name of NAMES) {
      const handler = handlers[name];
      if (handler) stops.push(this.on(name, handler as never));
    }
    return () => stops.forEach((stop) => stop());
  }

  listenerCount(name: PortalHookName): number {
    return this.listeners.get(name)?.size ?? 0;
  }

  /** True when at least one listener is registered, so a caller can skip building an event. */
  active(): boolean {
    for (const set of this.listeners.values()) if (set.size) return true;
    return false;
  }

  emitBeforeNavigate(event: BeforeNavigateEvent): void {
    this.emit("onBeforeNavigate", event);
  }

  emitNetworkResponse(event: NetworkResponseEvent): void {
    this.emit("onNetworkResponse", event);
  }

  emitChallengeDetected(event: ChallengeDetectedEvent): void {
    this.emit("onChallengeDetected", event);
  }

  /** A listener throwing is logged and contained: observation never breaks navigation. */
  private emit<K extends PortalHookName>(name: K, event: unknown): void {
    const set = this.listeners.get(name);
    if (!set?.size) return;
    for (const handler of [...set]) {
      try {
        (handler as (value: unknown) => void)(event);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[warn] ${name} listener failed: ${message}`);
      }
    }
  }

  reset(): void {
    this.listeners.clear();
  }
}

/** The engine-wide hook hub. */
export const portalHooks = new PortalHooks();
