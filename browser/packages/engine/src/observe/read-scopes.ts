// What a read covered, and whether it is a reread. A full-tree read is the baseline; reading the
// same scope again returns only what changed (a diff), because a page that just responded to a
// click rarely needs its whole tree repeated. A scoped read (a selector, one subtree, interactive
// controls only) is marked as such so its refs never replace the full tree's.

export interface ReadScopeStep {
  selector?: string | undefined;
  root?: string | undefined;
  interactive?: boolean | undefined;
  query?: string | undefined;
}

/** Stable name for the part of the page a read covered. */
export function readScopeKey(step: ReadScopeStep | undefined): string {
  if (!step) return "full";
  const parts: string[] = [];
  if (step.selector) parts.push(`selector=${step.selector}`);
  if (step.root) parts.push(`root=${step.root}`);
  if (step.interactive) parts.push("interactive");
  if (step.query) parts.push(`query=${step.query}`);
  return parts.length ? parts.join("|") : "full";
}

/** A read of part of the page: its refs stay apart from the full tree's. */
export function isScopedRead(step: ReadScopeStep | undefined): boolean {
  return Boolean(step && (step.selector || step.root || step.interactive || step.query));
}

/** A subtree read (`root`): its refs are part of the same tree, only fewer of them. */
export function isSubtreeRead(step: ReadScopeStep | undefined): boolean {
  return Boolean(step?.root) && !step?.selector && !step?.interactive && !step?.query;
}

/**
 * Whether this read is a reread of a scope already read since the target's document loaded,
 * which makes the diff the default. `full: true` and an explicit `diff`/`delta` keep control.
 */
export function shouldDiffOnReread(
  step: (ReadScopeStep & { full?: boolean | undefined }) | undefined,
  seen: ReadonlySet<string>,
): boolean {
  if (step?.full === true) return false;
  return seen.has(readScopeKey(step));
}
