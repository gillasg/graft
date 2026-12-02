// A client's running cells stop as soon as its socket closes or its process is gone: the bridge
// cancels each one in Chrome, ends it with an honest reason and closes the session's tabs.

export interface OwnedCell {
  session: string;
  client?: unknown;
}

export interface GoneCell {
  cellId: string;
  session: string;
}

/** The cells a gone client owned, so the caller can cancel, end and tidy each session once. */
export function cellsOfClient(cells: Map<string, OwnedCell>, client: unknown): GoneCell[] {
  const gone: GoneCell[] = [];
  for (const [cellId, cell] of cells)
    if (cell.client === client) gone.push({ cellId, session: cell.session });
  return gone;
}
