import type { HandoffIslandRequest } from "@browserkit/engine/cursor-bus";

// The hand-off, asked by the cursor's one box. While the overlay is mounted the engine hands it the
// ask (cursor-bus.ts) instead of putting a second card on the page. The overlay passes the request
// to its own orb.html frame, where the working bar folds into the compact ask (the request, an
// optional answer field, I'm done and Skip) and straight back. The frame is the extension's own
// origin, so the page can neither read the typed answer nor answer for the user.

export type HandoffAnswer = "done" | "cancelled" | { answer: string };

interface Size {
  w: number;
  h: number;
}

/** A bus event from the engine: a new ask, or undefined for `{ clear: true }` (it ended). */
export function handoffRequest(detail: unknown): HandoffIslandRequest | undefined {
  const request = detail as (HandoffIslandRequest & { clear?: boolean }) | null;
  if (!request || request.clear === true || !Number.isSafeInteger(request.tabId)) return undefined;
  return {
    tabId: request.tabId,
    message: String(request.message || "Graft needs you in this tab.").slice(0, 300),
    ...(request.confirm ? { confirm: String(request.confirm).slice(0, 60) } : {}),
    ...(request.box ? { box: request.box } : {}),
  };
}

/** The same runtime answer the engine's standalone card sends (native-browser-handoff.ts). */
export function sendHandoffAnswer(tabId: number, answer: HandoffAnswer): void {
  if (!chrome.runtime?.id) return;
  void chrome.runtime
    .sendMessage({ kind: "graft.handoff.answer", tabId, answer })
    .catch(() => undefined);
}

/** Asks that want a typed value (a code, a PIN, a choice) show a field; a plain "do this" does not. */
export function wantsTypedAnswer(message: string): boolean {
  return /\b(code|otp|pin|passcode|password|enter|type|choose|pick|which|select|reply|answer)\b|\?\s*$/i.test(
    message,
  );
}

/**
 * Where the asking island sits: 12px below the target's ring (above it, or beside it, when there
 * is no room), never over it; without a target, where the Working pill already was, so it grows in
 * place. Always whole inside the viewport with a 16px margin.
 */
export function islandPlace(input: {
  box?: { x: number; y: number; width: number; height: number };
  from: { x: number; y: number };
  size: Size;
  viewport: Size;
}): { x: number; y: number } {
  const { box, from, size, viewport } = input;
  const margin = 16;
  const gap = 12;
  let x = from.x + size.w > viewport.w - margin ? viewport.w - size.w - margin : from.x;
  let y = from.y + size.h > viewport.h - margin ? viewport.h - size.h - margin : from.y;
  if (box) {
    x = box.x;
    if (box.y + box.height + gap + size.h <= viewport.h - margin) y = box.y + box.height + gap;
    else if (box.y - gap - size.h >= margin) y = box.y - gap - size.h;
    else {
      y = box.y;
      const right = box.x + box.width + gap;
      x = right + size.w <= viewport.w - margin ? right : box.x - gap - size.w;
    }
  }
  return {
    x: Math.max(margin, Math.min(viewport.w - size.w - margin, x)),
    y: Math.max(margin, Math.min(viewport.h - size.h - margin, y)),
  };
}
