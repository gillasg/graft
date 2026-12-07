// Graft's own overlay (the cursor, the orb, the hand-off card, labelled-screenshot marks) is painted
// on the page, but it is not the page. Its accessibility nodes stay out of the state the agent
// reads. Engine-painted layers carry no attribute at all: they are the engine's registered hosts
// and its full-viewport fixed layers. The extension's long-lived cursor host has no attribute
// either and is found by its fixed inline style; older overlay hosts may still carry the opaque
// legacy marker.
import { evalIsolated } from "./cdp/isolated-world.js";
import { send } from "./cdp/send.js";
import { CURSOR_HOST_TEST } from "./cursor-bus.js";
import { queryNodes, subtreeBackendIds } from "./native-browser-dom.js";
import { ownHosts, ownOverlayHostsExpression } from "./observe/own-markers.js";

const OVERLAY_SELECTOR = "[data-v-7f3a2c1e]";
const CURSOR_HOST = `([...(document.documentElement || document.body).children].find((n) => ${CURSOR_HOST_TEST}) || null)`;

/**
 * Backend node ids inside Graft's overlay, each host's whole subtree included (shadow roots too).
 * Never throws: when the page has no overlay, or a read fails, the set is simply smaller.
 */
export async function overlayBackendIds(debuggee: chrome.debugger.Debuggee): Promise<Set<number>> {
  const ids = new Set<number>();
  for (const backendNodeId of ownHosts(debuggee.tabId)) ids.add(backendNodeId);
  const hosts = await queryNodes(debuggee, { by: "css", value: OVERLAY_SELECTOR }).catch(
    () => [] as number[],
  );
  for (const backendNodeId of hosts) await addSubtree(debuggee, { backendNodeId }, ids);
  await addStyleHosts(debuggee, ids);
  await addCursor(debuggee, ids);
  return ids;
}

/** Engine-painted full-viewport fixed layers: pointer-events off, above every page element. */
async function addStyleHosts(debuggee: chrome.debugger.Debuggee, ids: Set<number>): Promise<void> {
  const objects = await hostObjects(debuggee, ownOverlayHostsExpression());
  for (const objectId of objects) {
    await addSubtree(debuggee, { objectId }, ids);
    await send(debuggee, "Runtime.releaseObject", { objectId }, { label: "overlayIds" }).catch(
      () => undefined,
    );
  }
}

async function addCursor(debuggee: chrome.debugger.Debuggee, ids: Set<number>): Promise<void> {
  const objects = await hostObjects(debuggee, CURSOR_HOST);
  for (const objectId of objects) {
    await addSubtree(debuggee, { objectId }, ids);
    await send(debuggee, "Runtime.releaseObject", { objectId }, { label: "overlayIds" }).catch(
      () => undefined,
    );
  }
}

/** An expression yielding one element or an array of elements, as object handles. */
async function hostObjects(
  debuggee: chrome.debugger.Debuggee,
  expression: string,
): Promise<string[]> {
  const evaluated = (await evalIsolated(
    debuggee,
    { expression, objectGroup: "graft-own-overlay" },
    { label: "overlayIds", ms: 5_000 },
  ).catch(() => undefined)) as
    { result?: { objectId?: string; subtype?: string }; exceptionDetails?: unknown } | undefined;
  const objectId = evaluated?.result?.objectId;
  if (!objectId) return [];
  if (evaluated?.result?.subtype !== "array") return [objectId];
  const properties = (await send(
    debuggee,
    "Runtime.getProperties",
    { objectId, ownProperties: true },
    { label: "overlayIds" },
  ).catch(() => undefined)) as
    { result?: { name: string; value?: { objectId?: string; subtype?: string } }[] } | undefined;
  await send(debuggee, "Runtime.releaseObject", { objectId }, { label: "overlayIds" }).catch(
    () => undefined,
  );
  return (properties?.result ?? []).flatMap((property) =>
    /^\d+$/.test(property.name) &&
    property.value?.objectId &&
    property.value.subtype !== "null" &&
    property.value.subtype !== "undefined"
      ? [property.value.objectId]
      : [],
  );
}

async function addSubtree(
  debuggee: chrome.debugger.Debuggee,
  target: { backendNodeId: number } | { objectId: string },
  ids: Set<number>,
): Promise<void> {
  const subtree = await subtreeBackendIds(debuggee, target, "overlayIds").catch(
    () => new Set<number>(),
  );
  for (const id of subtree) ids.add(id);
}
