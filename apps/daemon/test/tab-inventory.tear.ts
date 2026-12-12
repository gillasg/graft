// Daemon tab-inventory concurrency model.
//
// Drives the real BrowserInventoryRegistry — the daemon's cached view of the extension's tabs,
// which gates every TARGET_LOST answer — through full snapshots, sequenced deltas, window
// removals and evictions, including concurrent rounds. The extension itself needs a real
// Chrome, so this models the closest layer that can run headlessly: the registry the daemon
// consults before it lets a chat act on a tab (see browser-control.test.mjs for the
// service-level harness). Invariants are stated against replies the registry actually gave.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { BrowserInventoryFull, BrowserTab, BrowserTargetKey } from "@graft/protocol";
import { BrowserInventoryRegistry } from "../src/browser-inventory-registry.js";

const CLIENT = "091b9308-1ee9-420e-b71f-a564a5a27701";
const RUN = "3ee7ba6e-5aad-4692-9e4e-fb4cff0964f8";
const INC = {
  inc1: "a1759117-6a6e-407e-b43d-e6100d9ffbd3",
  inc2: "b1759117-6a6e-407e-b43d-e6100d9ffbd3",
  inc3: "c1759117-6a6e-407e-b43d-e6100d9ffbd3",
} as const;
type IncKey = keyof typeof INC;

function target(tabId: number, inc: IncKey): BrowserTargetKey {
  return { clientInstanceId: CLIENT, browserRunId: RUN, tabId, tabIncarnation: INC[inc] };
}

function tab(tabId: number, inc: IncKey, epoch = 4): BrowserTab {
  return {
    target: target(tabId, inc),
    windowId: 4,
    index: 0,
    url: "https://example.test/page",
    title: "Synthetic page",
    status: "complete",
    active: true,
    pinned: false,
    groupId: -1,
    documentEpoch: epoch,
  };
}

function fullMessage(generation: number, tabs: BrowserTab[]): BrowserInventoryFull {
  return {
    kind: "browser.inventory.full",
    clientInstanceId: CLIENT,
    browserRunId: RUN,
    generation,
    windows: [{ windowId: 4, focused: true, state: "normal", type: "normal" }],
    tabs,
  };
}

function incName(incarnation: string): string {
  for (const key of Object.keys(INC) as IncKey[]) if (INC[key] === incarnation) return key;
  return "unknown";
}

interface App {
  registry: BrowserInventoryRegistry;
  seq: number;
  gen: number;
}

type Act =
  | { op: "full" }
  | { op: "fullNext" }
  | { op: "upsert"; tabId: 19 | 20; inc: IncKey }
  | { op: "upsertStaleSeq"; tabId: 19 | 20; inc: IncKey }
  | { op: "remove"; tabId: 19 | 20; inc: IncKey }
  | { op: "evict"; tabId: 19 | 20; inc: IncKey }
  | { op: "windowRemove" }
  | { op: "windowUpsert" };

interface Reply {
  applied?: boolean;
  expectedSequence?: number;
  sequence: number;
  full?: "ok" | "duplicate" | "rejected";
  evicted?: boolean;
}

interface Snap {
  generation: number;
  tabs: string[];
  windows: number[];
}

interface State {
  live: string[];
  lastSeq: number;
  windowUp: boolean;
}

function fullReply(app: App, a: Extract<Act, { op: "full" | "fullNext" }>): Reply {
  const generation = a.op === "full" ? 1 : app.gen + 1;
  const tabs = a.op === "full" ? [tab(19, "inc1")] : [tab(19, "inc2", 0)];
  const result = app.registry.applyFull(fullMessage(generation, tabs));
  const full = result === "duplicate" ? "duplicate" : result ? "ok" : "rejected";
  if (full === "ok") {
    app.seq = 1;
    app.gen = generation;
  }
  return { full, sequence: 0 };
}

type Delta =
  | { kind: "tab.upsert"; tab: BrowserTab }
  | { kind: "tab.remove"; target: BrowserTargetKey }
  | { kind: "window.remove"; windowId: number }
  | {
      kind: "window.upsert";
      window: { windowId: number; focused: boolean; state: "normal"; type: "normal" };
    };

function deltaFor(a: Act): Delta {
  if (a.op === "upsert" || a.op === "upsertStaleSeq")
    return { kind: "tab.upsert", tab: tab(a.tabId, a.inc) };
  if (a.op === "remove") return { kind: "tab.remove", target: target(a.tabId, a.inc) };
  if (a.op === "windowRemove") return { kind: "window.remove", windowId: 4 };
  return {
    kind: "window.upsert",
    window: { windowId: 4, focused: true, state: "normal", type: "normal" },
  };
}

function deltaReply(app: App, a: Act): Reply {
  const sequence = a.op === "upsertStaleSeq" ? Math.max(1, app.seq - 1) : app.seq++;
  const result = app.registry.applyDelta({
    kind: "browser.inventory.delta",
    clientInstanceId: CLIENT,
    browserRunId: RUN,
    generation: Math.max(1, app.gen),
    sequence,
    delta: deltaFor(a),
  });
  return { applied: result?.applied, expectedSequence: result?.expectedSequence, sequence };
}

const inventory = host<App, Act, Reply, Snap>({
  open: (): App => ({ registry: new BrowserInventoryRegistry(), seq: 1, gen: 0 }),
  act: (app, a) => {
    if (a.op === "full" || a.op === "fullNext") return fullReply(app, a);
    if (a.op === "evict")
      return { evicted: app.registry.evict(target(a.tabId, a.inc)), sequence: 0 };
    return deltaReply(app, a);
  },
  observe: (app) => {
    const inv = app.registry.get(CLIENT);
    return {
      generation: inv?.generation ?? 0,
      tabs: (inv?.tabs ?? [])
        .map((item) => `${item.target.tabId}:${incName(item.target.tabIncarnation)}`)
        .sort(),
      windows: (inv?.windows ?? []).map((item) => item.windowId).sort((x, y) => x - y),
    };
  },
});

export default test<Act, State, { inventory: typeof inventory }>({
  id: "tab-inventory",
  maxSteps: 14,
  concurrency: 2,
  hosts: { inventory },
  state: (): State => ({ live: [], lastSeq: 0, windowUp: false }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "full" }, 1),
      choice<Act>({ op: "fullNext" }, 1),
      choice<Act>({ op: "upsert", tabId: 19, inc: "inc1" }, 3),
      choice<Act>({ op: "upsert", tabId: 19, inc: "inc2" }, 2),
      choice<Act>({ op: "upsert", tabId: 20, inc: "inc1" }, 2),
      choice<Act>({ op: "upsert", tabId: 20, inc: "inc3" }, 1),
      choice<Act>({ op: "upsertStaleSeq", tabId: 20, inc: "inc1" }, 1),
      choice<Act>({ op: "remove", tabId: 19, inc: "inc1" }, 1),
      choice<Act>({ op: "remove", tabId: 19, inc: "inc2" }, 1),
      choice<Act>({ op: "evict", tabId: 19, inc: "inc1" }, 2),
      choice<Act>({ op: "evict", tabId: 19, inc: "inc2" }, 1),
      choice<Act>({ op: "evict", tabId: 20, inc: "inc1" }, 1),
      choice<Act>({ op: "windowRemove" }, 1),
      choice<Act>({ op: "windowUpsert" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.inventory.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    const action = sent.action;
    if (r.full === "ok") {
      w.state.live = action.op === "full" ? ["19:inc1"] : ["19:inc2"];
      w.state.lastSeq = 0;
      w.state.windowUp = true;
      return;
    }
    if (action.op === "evict") {
      if (r.evicted) {
        const key = `${action.tabId}:${action.inc}`;
        w.state.live = w.state.live.filter((item) => item !== key);
      }
      return;
    }
    if (r.applied) {
      assert(
        r.sequence === w.state.lastSeq + 1,
        "applied-sequence-contiguous",
        `delta seq ${r.sequence} applied after ${w.state.lastSeq}`,
      );
      w.state.lastSeq = r.sequence;
      if (action.op === "upsert" || action.op === "upsertStaleSeq") {
        const key = `${action.tabId}:${action.inc}`;
        w.state.live = [
          ...w.state.live.filter((item) => !item.startsWith(`${action.tabId}:`)),
          key,
        ];
      } else if (action.op === "remove") {
        const key = `${action.tabId}:${action.inc}`;
        w.state.live = w.state.live.filter((item) => item !== key);
      } else if (action.op === "windowRemove") {
        w.state.live = [];
        w.state.windowUp = false;
      } else if (action.op === "windowUpsert") {
        w.state.windowUp = true;
      }
    }
  },
  check(w) {
    expect(w.snapshots.inventory.tabs, "snapshot-tab-set").toEqual([...w.state.live].sort());
    const tabIds = w.snapshots.inventory.tabs.map((item) => item.split(":")[0]);
    expect(new Set(tabIds).size === tabIds.length, "snapshot-tabids-unique").toEqual(true);
    expect(w.snapshots.inventory.windows.includes(4), "snapshot-window-presence").toEqual(
      w.state.windowUp,
    );
  },
});
