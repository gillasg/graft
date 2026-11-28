// Graft's own reads of a page (text, data, geometry, hit tests, overlay and challenge checks) run
// in an isolated world: the same DOM, but a separate set of JS globals. A page that wraps
// document.getElementById or Element.prototype.querySelector to catch automation never sees
// these calls, and no helper name of ours can show up in one of its Error stacks.
//
// One world per tab and session (an out-of-process frame has its own session), made lazily with
// Page.createIsolatedWorld and an empty world name, so nothing about it names Graft. The Runtime
// domain is never enabled for it: the context id comes straight from the create call. A
// navigation drops the world; the next call sees "Cannot find context", makes a fresh one and
// runs again. A page that refuses isolated worlds (some internal schemes) is evaluated in its own
// world, as before, so a read still answers.

import { send, type SendOptions } from "./send.js";
import { isContextGone, withContextRetry } from "./context-retry.js";

/** The name every Graft isolated world is made with: nothing a page or a probe can tie to us. */
export const ISOLATED_WORLD_NAME = "";

const worlds = new Map<string, Promise<number | undefined>>();

function worldKey(debuggee: chrome.debugger.Debuggee): string | undefined {
  if (debuggee.tabId === undefined) return undefined;
  return `${debuggee.tabId}|${(debuggee as { sessionId?: string }).sessionId ?? ""}`;
}

async function makeWorld(debuggee: chrome.debugger.Debuggee): Promise<number | undefined> {
  const tree = (await send(debuggee, "Page.getFrameTree", undefined, {
    label: "isolatedWorld",
  }).catch(() => undefined)) as { frameTree?: { frame?: { id?: string } } } | undefined;
  const frameId = tree?.frameTree?.frame?.id;
  if (!frameId) return undefined;
  const made = (await send(
    debuggee,
    "Page.createIsolatedWorld",
    { frameId, worldName: ISOLATED_WORLD_NAME },
    { label: "isolatedWorld" },
  ).catch(() => undefined)) as { executionContextId?: number } | undefined;
  return typeof made?.executionContextId === "number" ? made.executionContextId : undefined;
}

/** The tab's cached isolated-world context id, made on first use; undefined when none can be. */
export async function isolatedContext(
  debuggee: chrome.debugger.Debuggee,
): Promise<number | undefined> {
  const key = worldKey(debuggee);
  if (key === undefined) return makeWorld(debuggee);
  let world = worlds.get(key);
  if (!world) {
    world = makeWorld(debuggee);
    worlds.set(key, world);
  }
  const contextId = await world;
  // A failed create is not remembered: the frame may simply have been mid-commit.
  if (contextId === undefined && worlds.get(key) === world) worlds.delete(key);
  return contextId;
}

/** Forgets the tab's worlds (all sessions), so the next call makes a fresh one. */
export function forgetIsolatedWorld(tabId: number, sessionId?: string): void {
  if (sessionId !== undefined) {
    worlds.delete(`${tabId}|${sessionId}`);
    return;
  }
  for (const key of [...worlds.keys()]) if (key.startsWith(`${tabId}|`)) worlds.delete(key);
}

/** Runtime.evaluate in the tab's isolated world. Same params and answer as Runtime.evaluate. */
export async function evalIsolated<T = unknown>(
  debuggee: chrome.debugger.Debuggee,
  params: Record<string, unknown> & { expression: string },
  options?: SendOptions,
): Promise<T> {
  // A caller that already aimed at a context (a frame's own world) keeps it.
  if (params.contextId !== undefined) return send<T>(debuggee, "Runtime.evaluate", params, options);
  const key = worldKey(debuggee);
  const forget = () => {
    if (key !== undefined) worlds.delete(key);
  };
  return withContextRetry(
    async () => {
      const contextId = await isolatedContext(debuggee);
      const answer = (await send(
        debuggee,
        "Runtime.evaluate",
        { ...params, ...(contextId === undefined ? {} : { contextId }) },
        options,
      ).catch((error: unknown) => {
        if (isContextGone(error)) forget();
        throw error;
      })) as T & { exceptionDetails?: { text?: string; exception?: { description?: string } } };
      // A context that died between lookup and use can also come back as an exception.
      const detail = answer?.exceptionDetails;
      if (detail && isContextGone(detail.exception?.description ?? detail.text ?? "")) {
        forget();
        throw new Error(detail.exception?.description ?? detail.text);
      }
      return answer;
    },
    { invalidate: forget },
  );
}

try {
  chrome.tabs?.onRemoved?.addListener((tabId) => forgetIsolatedWorld(tabId));
} catch {
  // Tests and workers without the tabs API keep the cache until it goes stale.
}

/**
 * DOM.resolveNode into the tab's isolated world, so Runtime.callFunctionOn on the answer runs
 * there. Falls back to the page's world when no isolated world can be made.
 */
export async function resolveNodeIsolated(
  debuggee: chrome.debugger.Debuggee,
  params: { backendNodeId?: number; nodeId?: number; objectGroup?: string },
  options?: SendOptions,
): Promise<{ object?: { objectId?: string } }> {
  const resolve = async () => {
    const executionContextId = await isolatedContext(debuggee);
    return (await send(
      debuggee,
      "DOM.resolveNode",
      { ...params, ...(executionContextId === undefined ? {} : { executionContextId }) },
      options,
    )) as { object?: { objectId?: string } };
  };
  const key = worldKey(debuggee);
  return withContextRetry(resolve, {
    invalidate: () => {
      if (key !== undefined) worlds.delete(key);
    },
  });
}
