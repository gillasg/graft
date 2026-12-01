// Answers a person gives during a handoff. A plain answer (a choice, some text, a yes/no) may be
// reused when the same question comes back unchanged. A secret (a password, a one-time code, a
// security answer, a key) is returned to agent code only as an opaque handle: it prints as a
// marker and an id, never as the value, and the value is released once, whole, to a fill at the
// page and field it was asked for. It is never cached, logged, serialised or reused.

import { PROTECTED_MARKER } from "@browserkit/site-mapper/protected-marker";

export type AnswerType = "choice" | "text" | "confirm" | "secret" | "code" | "login";

export interface AnswerAsk {
  id: string;
  type: AnswerType;
  prompt: string;
  options?: readonly string[];
}

/** Where a secret may be filled: the page origin and the field it was asked for. */
export interface FillTarget {
  origin: string;
  field: string;
}

export interface ProtectedHandle {
  readonly kind: "protected-answer";
  readonly id: string;
}

const PROTECTED_TYPES: ReadonlySet<AnswerType> = new Set(["secret", "code", "login"]);

export function isProtectedType(type: AnswerType): boolean {
  return PROTECTED_TYPES.has(type);
}

export class FillTargetMismatch extends Error {
  readonly code = "fill_target_mismatch";
}

/** The live page must still be the page and field the answer was asked for. */
export function checkFillTarget(requested: FillTarget, live: FillTarget): void {
  if (originOf(requested.origin) !== originOf(live.origin))
    throw new FillTargetMismatch("the page changed origin since the answer was asked for");
  if (requested.field !== live.field)
    throw new FillTargetMismatch("the focused field is not the one the answer was asked for");
}

function originOf(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

function makeHandle(id: string): ProtectedHandle {
  const text = `${PROTECTED_MARKER}${id}`;
  const handle = {
    kind: "protected-answer" as const,
    id,
    toString: () => text,
    toJSON: () => text,
    [Symbol.toPrimitive]: () => text,
    [Symbol.for("nodejs.util.inspect.custom")]: () => text,
  };
  return Object.freeze(handle);
}

export function isProtectedHandle(value: unknown): value is ProtectedHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "protected-answer"
  );
}

interface Held {
  value: string;
  target: FillTarget;
}

export class ProtectedAnswers {
  readonly #held = new Map<string, Held>();
  readonly #reusable = new Map<string, unknown>();

  /** Records an answer; a secret comes back as a handle bound to where it may be filled. */
  answer(ask: AnswerAsk, value: unknown, target?: FillTarget): unknown {
    if (!isProtectedType(ask.type)) {
      this.#reusable.set(askKey(ask), value);
      return value;
    }
    if (typeof value !== "string") throw new Error("a protected answer must be text");
    if (!target) throw new Error("a protected answer needs the page and field it is for");
    const id = randomId();
    this.#held.set(id, { value, target: { ...target } });
    return makeHandle(id);
  }

  /** A plain answer to the same question (id, type, prompt and options); never a secret. */
  reuse(ask: AnswerAsk): unknown {
    if (isProtectedType(ask.type)) return undefined;
    return this.#reusable.get(askKey(ask));
  }

  /** Releases a secret once, whole, to a fill at the page and field it was asked for. */
  consume(handle: unknown, live: FillTarget): string {
    if (!isProtectedHandle(handle)) throw new Error("not a protected answer handle");
    const held = this.#held.get(handle.id);
    if (!held) throw new Error("this protected answer was already used or discarded");
    this.#held.delete(handle.id);
    checkFillTarget(held.target, live);
    return held.value;
  }

  /** Where a held secret may be filled (no value), or undefined once used. */
  targetOf(handle: unknown): FillTarget | undefined {
    if (!isProtectedHandle(handle)) return undefined;
    const held = this.#held.get(handle.id);
    return held ? { ...held.target } : undefined;
  }

  discard(handle: unknown): void {
    if (isProtectedHandle(handle)) this.#held.delete(handle.id);
  }

  /** Drops every held secret, as when the run or handoff ends. */
  clear(): void {
    this.#held.clear();
  }

  get pending(): number {
    return this.#held.size;
  }
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function askKey(ask: AnswerAsk): string {
  return JSON.stringify([ask.id, ask.type, ask.prompt, [...(ask.options ?? [])]]);
}
