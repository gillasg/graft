// Builds the response hook event from a CDP Network.responseReceived params, bounded so a huge
// header set never lands in a listener's lap. Kept out of the network recorder so its hot path
// pays one call when a listener exists and nothing when none does.
import { portalHooks } from "./portal-hooks.js";

export function emitNetworkResponseHook(
  tabId: number,
  entry: { url?: string; mimeType?: string },
  response: Record<string, unknown>,
): void {
  if (!portalHooks.listenerCount("onNetworkResponse")) return;
  const values: Record<string, string> = {};
  const list = Array.isArray(response.headers) ? (response.headers as unknown[]) : [];
  for (const raw of list) {
    const header = raw as Record<string, unknown>;
    const name = String(header.name ?? "").toLowerCase();
    const value = String(header.value ?? "");
    if (name && value.length < 2048) values[name] = value;
  }
  portalHooks.emitNetworkResponse({
    ...(tabId >= 0 ? { tabId } : {}),
    url: String(entry.url ?? ""),
    status: Number(response.status),
    ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
    ...(values["content-type"] ? { contentType: values["content-type"] } : {}),
    headers: values,
    ...(response.fromCache === true ? { fromCache: true } : {}),
  });
}
