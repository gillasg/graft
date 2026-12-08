// Refs survive a framework remount. A snapshot's refs were numbered by position only, so when
// React unmounted a button and mounted its replacement between two reads, every later id moved and
// the agent's `e12` went STALE_REF. Each ref is now also known by a signature — its role, its first
// 100 name characters and its position among nodes that share both — and the next read hands the
// same ref back to the node with the same signature. Unchanged nodes keep their exact ids; a node
// that was replaced in place keeps its id too, and the replacement is recorded.

/** Longest part of a node's name a signature looks at. */
export const REF_SIGNATURE_NAME_LIMIT = 100;

export interface RefCandidate {
  backendNodeId: number;
  role: string;
  name: string;
  /** The id this node would get without recycling (its position in this read). */
  fallbackRef: string;
}

export interface PriorRef {
  backendNodeId: number;
  ref: string;
}

export interface RefReplacement {
  ref: string;
  signature: string;
  backendNodeId: number;
  previousBackendNodeId?: number;
}

export interface RecycleResult {
  /** signature → ref, for the next read of the same target. */
  signatures: Map<string, string>;
  /** Ref → what took its place this read (a remount), for notes and diagnostics. */
  replacements: Map<string, RefReplacement>;
  /** The ref assigned to every candidate, in order. */
  refs: string[];
  /** Ref and signature for every candidate, in order. */
  assignments: { ref: string; signature: string }[];
}

function clean(value: string, max: number): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** `role::name(0..100)::nth`: stable across a remount, distinct between lookalikes. */
export function refSignature(role: string, name: string, nth: number): string {
  const suffix = Number.isFinite(nth) && nth > 0 ? `::${Math.floor(nth)}` : "::0";
  return `${clean(role, 80).toLowerCase()}::${clean(name, REF_SIGNATURE_NAME_LIMIT)}${suffix}`;
}

/** The waypoints of a signature, so a stale ref can be found again in the live DOM. */
export function parseRefSignature(
  signature: string,
): { role: string; name: string; nth: number } | undefined {
  const head = /^(.*?)::(.*?)::(\d+)$/.exec(signature);
  if (!head) return undefined;
  return { role: head[1] ?? "", name: head[2] ?? "", nth: Number(head[3]) || 0 };
}

/**
 * Assigns refs to one read's candidates, reusing the ref of the node with the same signature from
 * the read before. A signature seen for the first time keeps its positional ref.
 */
export function recycleRefs(
  candidates: readonly RefCandidate[],
  previous?: {
    signatures?: ReadonlyMap<string, string> | undefined;
    refs?: ReadonlyMap<string, PriorRef> | undefined;
  },
  limit = REF_SIGNATURE_NAME_LIMIT,
): RecycleResult {
  const counts = new Map<string, number>();
  const signatures = new Map<string, string>();
  const replacements = new Map<string, RefReplacement>();
  const used = new Set<string>();
  const refs: string[] = [];
  const assignments: { ref: string; signature: string }[] = [];
  for (const candidate of candidates) {
    const role = clean(candidate.role, 80).toLowerCase();
    const name = clean(candidate.name, limit);
    const shared = `${role}::${name}`;
    const nth = counts.get(shared) ?? 0;
    counts.set(shared, nth + 1);
    const signature = refSignature(role, name, nth);
    const priorRef = previous?.signatures?.get(signature);
    const recycled = priorRef && !used.has(priorRef) ? priorRef : undefined;
    const ref = recycled ?? candidate.fallbackRef;
    used.add(ref);
    signatures.set(signature, ref);
    refs.push(ref);
    assignments.push({ ref, signature });
    const prior = recycled ? previous?.refs?.get(recycled) : undefined;
    if (prior && prior.backendNodeId !== candidate.backendNodeId) {
      replacements.set(ref, {
        ref,
        signature,
        backendNodeId: candidate.backendNodeId,
        previousBackendNodeId: prior.backendNodeId,
      });
    }
  }
  return { signatures, replacements, refs, assignments };
}

/** A bounded signature index: the last `max` targets' signature → ref maps, oldest dropped first. */
export class SignatureIndex {
  private readonly entries = new Map<string, Map<string, string>>();

  constructor(private readonly max = 8) {}

  get(key: string): Map<string, string> | undefined {
    const found = this.entries.get(key);
    // Re-inserting moves the key to the end, so iteration order is least recently used first.
    if (found) {
      this.entries.delete(key);
      this.entries.set(key, found);
    }
    return found;
  }

  set(key: string, signatures: Map<string, string>): void {
    this.entries.delete(key);
    this.entries.set(key, signatures);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Drops every target's map whose key starts with this prefix (a document navigated). */
  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()])
      if (key.startsWith(prefix)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
