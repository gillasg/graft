// "Did you mean …?" for a mistyped command: the closest name within a small edit distance.

export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, previous + cost);
      previous = kept;
    }
  }
  return row[b.length] ?? 0;
}

/** The known name closest to `typed`, when it is close enough to be a typo. */
export function suggestCommand(typed: string, names: readonly string[]): string | undefined {
  const limit = Math.max(1, Math.min(3, Math.ceil(typed.length / 3)));
  let best: { name: string; distance: number } | undefined;
  for (const name of names) {
    const distance = name.startsWith(typed) && typed.length >= 3 ? 0.5 : editDistance(typed, name);
    if (distance <= limit && (!best || distance < best.distance)) best = { name, distance };
  }
  return best?.name;
}

/** The stderr line for an unknown command. */
export function unknownCommandLine(typed: string, names: readonly string[]): string {
  const near = suggestCommand(typed, names);
  return `Unknown command '${typed}'.${near ? ` Did you mean 'graft ${near}'?` : ""} Run 'graft --help' for the list.`;
}
