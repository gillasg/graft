// The live side of protected answers (protected-answers.ts). A sign-in hand-off ({kind: "auth"})
// that the user answers by typing returns agent code only the handle's text, never the value: a
// password, one-time code or PIN stays here, bound to the page origin and field it was asked for.
// A fill whose value is that text is resolved here right before it types, once, and only when the
// live tab is still on that origin and the fill aims at that field; anything else is refused.

import type { HandoffMeta } from "@browserkit/protocol";
import { PROTECTED_MARKER } from "@browserkit/site-mapper/protected-marker";
import { ProtectedAnswers, type AnswerType, type FillTarget } from "./protected-answers.js";

/** Any field on the asked-for origin, when the hand-off named none. */
export const ANY_FIELD = "*";

const store = new ProtectedAnswers();

/** The protected store this engine uses (tests read its pending count). */
export function protectedStore(): ProtectedAnswers {
  return store;
}

/** The answer type a hand-off's typed text is: a sign-in's text is always a secret. */
export function handoffAnswerType(meta: HandoffMeta): AnswerType {
  return meta.kind === "auth" ? "secret" : "text";
}

/** The canonical name of a fill's field, so a hand-off and a fill name it the same way. */
export function fieldKey(field: unknown): string {
  if (field === undefined || field === null || field === "") return ANY_FIELD;
  return typeof field === "string" ? field : JSON.stringify(field);
}

/** What agent code gets back for a typed hand-off answer. */
export function protectTypedAnswer(
  text: string,
  meta: HandoffMeta,
  target: { url: string; field?: unknown },
): string {
  const type = handoffAnswerType(meta);
  const ask = { id: `handoff:${target.url}`, type, prompt: meta.kind ?? "" };
  const answer = store.answer(ask, text, { origin: target.url, field: fieldKey(target.field) });
  return String(answer);
}

export function isProtectedText(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PROTECTED_MARKER);
}

/**
 * A fill's real value. Plain text passes through; a protected handle's text is released once to
 * this origin and field, or the fill is refused (FillTargetMismatch, or already used).
 */
export function resolveFillValue(value: string, live: { url: string; field: unknown }): string {
  if (!isProtectedText(value)) return value;
  const handle = { kind: "protected-answer" as const, id: value.slice(PROTECTED_MARKER.length) };
  const bound = store.targetOf(handle);
  const target: FillTarget = {
    origin: live.url,
    field: bound?.field === ANY_FIELD ? ANY_FIELD : fieldKey(live.field),
  };
  return store.consume(handle, target);
}

/** The run or hand-off ended: no secret outlives it. */
export function clearProtectedAnswers(): void {
  store.clear();
}
