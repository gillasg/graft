// MCP HTTP session concurrency model.
//
// Drives the real SessionRegistry and StreamRouter behind `graft mcp --http` (Streamable HTTP)
// with an injected clock: concurrent creates, owner and foreign resolves, deletes, idle expiry,
// stream attachment and subscription broadcasts from two clients. The full HTTP round trip is
// covered by mcp-http.test.mjs; this models the registry/router layer those requests race on,
// where a foreign token extending a session's life or a subscription event reaching the wrong
// session would live.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { ServerResponse } from "node:http";
import { SessionRegistry, StreamRouter } from "../src/mcp-http-sessions.js";

const IDLE_MS = 1000;
const MAX_SESSIONS = 3;
type Client = "alice" | "bob";

class FakeStream {
  writes: string[] = [];
  ended = false;
  private closeHandlers: Array<() => void> = [];

  on(event: string, fn: () => void): void {
    if (event === "close") this.closeHandlers.push(fn);
  }

  write(data: string): void {
    this.writes.push(data);
  }

  end(): void {
    this.ended = true;
    this.fireClose();
  }

  fireClose(): void {
    for (const fn of this.closeHandlers) fn();
    this.closeHandlers = [];
  }
}

interface App {
  registry: SessionRegistry;
  router: StreamRouter;
  clock: { now: number };
  streams: Map<string, FakeStream[]>;
  clientOf: Map<string, Client>;
  latest: Map<Client, string>;
}

type Act =
  | { op: "create"; client: Client }
  | { op: "resolve"; client: Client; target: Client }
  | { op: "delete"; target: Client }
  | { op: "advance"; by: 600 | 1001 }
  | { op: "attach"; target: Client }
  | { op: "closeStreams"; target: Client }
  | { op: "bindSub"; target: Client }
  | { op: "broadcastSub" }
  | { op: "broadcastGeneral" }
  | { op: "closeSession"; target: Client };

interface Reply {
  status?: string;
  createdId?: string | null;
  createdClient?: Client;
  attached?: boolean;
  clock?: number;
  delivered?: Partial<Record<Client, number>>;
  sessionClient?: string;
  boundId?: string;
  actedId?: string;
}

interface Snap {
  size: number;
  liveIds: string[];
  writes: Record<Client, number>;
  subOwner: Client | null;
}

interface SessionTrack {
  id: string;
  client: Client;
  lastOkAt: number;
  streamOpen: boolean;
  streamCount: number;
  dead: boolean;
}

interface State {
  sessions: SessionTrack[];
  clock: number;
  writes: Record<Client, number>;
  subOwner: { id: string; client: Client } | null;
}

function createReply(app: App, client: Client): Reply {
  const session = app.registry.create(client);
  if (session) {
    app.clientOf.set(session.id, client);
    app.latest.set(client, session.id);
  }
  return { createdId: session?.id ?? null, createdClient: client };
}

function broadcastReply(
  app: App,
  a: Extract<Act, { op: "broadcastSub" | "broadcastGeneral" }>,
): Reply {
  const message =
    a.op === "broadcastSub"
      ? { method: "notifications/events/emitted", params: { subscriptionId: "sub-1" } }
      : { method: "notifications/other", params: {} };
  app.router.broadcast(message);
  const delivered: Partial<Record<Client, number>> = {};
  for (const [id, list] of app.streams) {
    const client = app.clientOf.get(id);
    if (!client) continue;
    const total = list.reduce((sum, stream) => sum + stream.writes.length, 0);
    delivered[client] = (delivered[client] ?? 0) + total;
  }
  // `delivered` is the cumulative write count per client across every stream ever attached;
  // the test derives its own expectation from session ownership and compares in `check`.
  return { delivered };
}

function resolveReply(app: App, a: Extract<Act, { op: "resolve" }>, id: string | undefined): Reply {
  if (!id) return { status: "unknown" };
  const found = app.registry.resolve(id, a.client);
  return {
    status: found.status,
    sessionClient: found.status === "unknown" ? undefined : found.session.client,
    actedId: id,
  };
}

function attachReply(app: App, id: string): Reply {
  if (!app.registry.lookup(id)) return { attached: false, actedId: id };
  const stream = new FakeStream();
  app.router.attach(id, stream as unknown as ServerResponse);
  const list = app.streams.get(id) ?? [];
  list.push(stream);
  app.streams.set(id, list);
  return { attached: true, actedId: id };
}

function bindReply(app: App, id: string): Reply {
  // Production binds only after a subscribe that succeeded on a live session.
  if (!app.registry.lookup(id)) return { actedId: id };
  app.router.bindSubscription(id, "events/subscribe", { result: { subscriptionId: "sub-1" } });
  return { boundId: id, actedId: id };
}

type SessionAct = Exclude<Act, { op: "create" | "advance" | "broadcastSub" | "broadcastGeneral" }>;

function sessionActReply(app: App, a: SessionAct, id: string | undefined): Reply {
  if (a.op === "resolve") return resolveReply(app, a, id);
  if (!id) return {};
  if (a.op === "delete" || a.op === "closeSession") {
    app.registry.delete(id);
    app.router.closeSession(id);
    return { actedId: id };
  }
  if (a.op === "attach") return attachReply(app, id);
  if (a.op === "closeStreams") {
    for (const stream of app.streams.get(id) ?? []) stream.fireClose();
    return { actedId: id };
  }
  return bindReply(app, id);
}

function actReply(app: App, a: Act): Reply {
  if (a.op === "create") return createReply(app, a.client);
  if (a.op === "advance") {
    app.clock.now += a.by;
    app.registry.sweep();
    return { clock: app.clock.now };
  }
  if (a.op === "broadcastSub" || a.op === "broadcastGeneral") return broadcastReply(app, a);
  return sessionActReply(app, a, app.latest.get(a.target));
}

const sessions = host<App, Act, Reply, Snap>({
  open: (): App => {
    const clock = { now: 0 };
    const router = new StreamRouter();
    const registry = new SessionRegistry({
      idleMs: IDLE_MS,
      max: MAX_SESSIONS,
      now: () => clock.now,
      hasStream: (id) => router.has(id),
    });
    return {
      registry,
      router,
      clock,
      streams: new Map(),
      clientOf: new Map(),
      latest: new Map(),
    };
  },
  close: (app) => {
    app.registry.stop();
    app.router.closeAll();
  },
  act: (app, a) => actReply(app, a),
  observe: (app) => {
    const liveIds: string[] = [];
    const writes: Record<Client, number> = { alice: 0, bob: 0 };
    for (const [id, list] of app.streams) {
      const client = app.clientOf.get(id);
      if (client) for (const stream of list) writes[client] += stream.writes.length;
    }
    for (const id of app.clientOf.keys()) if (app.registry.lookup(id)) liveIds.push(id);
    const ownerId = app.router.ownerOf("sub-1");
    return {
      size: app.registry.size(),
      liveIds: liveIds.sort(),
      writes,
      subOwner: ownerId ? (app.clientOf.get(ownerId) ?? null) : null,
    };
  },
});

function expectedOwnerClient(w: { state: State }): Client | null {
  if (!w.state.subOwner) return null;
  const owner = w.state.sessions.find((s) => s.id === w.state.subOwner?.id && !s.dead);
  return owner ? owner.client : null;
}

function trackFor(w: { state: State }, client: Client): SessionTrack | undefined {
  const list = w.state.sessions.filter((s) => s.client === client && !s.dead);
  return list[list.length - 1];
}

function trackById(w: { state: State }, id: string | undefined): SessionTrack | undefined {
  return id ? w.state.sessions.find((s) => s.id === id) : undefined;
}

type ResolveAction = Extract<Act, { op: "resolve" }>;
type BroadcastAction = Extract<Act, { op: "broadcastSub" | "broadcastGeneral" }>;

function replyResolve(w: { state: State }, action: ResolveAction, r: Reply): void {
  assert(
    r.status !== "ok" || r.sessionClient === action.client,
    "resolve-ok-only-for-owner",
    `${action.client} resolved a session owned by ${String(r.sessionClient)}`,
  );
  assert(
    r.status !== "ok" || action.client === action.target,
    "foreign-resolve-never-ok",
    `${action.client} got ok on ${action.target}'s session`,
  );
  if (r.status === "ok") {
    const track = trackById(w, r.actedId) ?? trackFor(w, action.target);
    if (track) track.lastOkAt = w.state.clock;
  }
}

function expectedBroadcastWrites(
  w: { state: State },
  action: BroadcastAction,
): Record<Client, number> {
  const expected: Record<Client, number> = { alice: 0, bob: 0 };
  if (action.op === "broadcastGeneral") {
    for (const track of w.state.sessions)
      if (!track.dead) expected[track.client] += track.streamCount;
    return expected;
  }
  const owner = w.state.subOwner
    ? w.state.sessions.find((s) => s.id === w.state.subOwner?.id && !s.dead)
    : undefined;
  if (owner) expected[owner.client] += owner.streamCount;
  return expected;
}

function replyBroadcast(w: { state: State }, action: BroadcastAction, r: Reply): void {
  const expected = expectedBroadcastWrites(w, action);
  if (action.op === "broadcastSub" && r.delivered) {
    for (const client of ["alice", "bob"] as Client[]) {
      const actualDelta = (r.delivered[client] ?? w.state.writes[client]) - w.state.writes[client];
      if (client !== expectedOwnerClient(w)) {
        assert(
          actualDelta === 0,
          "subscription-broadcast-owner-only",
          `${client} received a subscription event owned by ${expectedOwnerClient(w) ?? "nobody"}`,
        );
      }
    }
  }
  w.state.writes = {
    alice: w.state.writes.alice + expected.alice,
    bob: w.state.writes.bob + expected.bob,
  };
}

function replyLifecycle(w: { state: State }, action: Act, r: Reply): boolean {
  if (action.op === "create" && r.createdId) {
    w.state.sessions.push({
      id: r.createdId,
      client: action.client,
      lastOkAt: w.state.clock,
      streamOpen: false,
      streamCount: 0,
      dead: false,
    });
    return true;
  }
  if (action.op === "advance" && r.clock !== undefined) {
    w.state.clock = r.clock;
    return true;
  }
  if (action.op === "resolve") replyResolve(w, action, r);
  else if (action.op === "broadcastSub" || action.op === "broadcastGeneral")
    replyBroadcast(w, action, r);
  else return false;
  return true;
}

function replyStreamOps(w: { state: State }, action: Act, r: Reply): void {
  if (action.op === "attach") {
    const track = trackById(w, r.actedId) ?? trackFor(w, action.target);
    if (track && r.attached) {
      track.streamOpen = true;
      track.streamCount += 1;
    }
    return;
  }
  if (action.op === "closeStreams") {
    const track = trackById(w, r.actedId) ?? trackFor(w, action.target);
    if (track) {
      track.streamOpen = false;
      track.streamCount = 0;
    }
    return;
  }
  if (action.op === "bindSub" && r.boundId) {
    // No live session, no bind: the router is untouched, so ownership stays where it was.
    w.state.subOwner = { id: r.boundId, client: action.target };
  }
  if (action.op === "delete" || action.op === "closeSession") replyTrackEnd(w, r, action.target);
}

function replyTrackEnd(w: { state: State }, r: Reply, target: Client): void {
  const track = trackById(w, r.actedId) ?? trackFor(w, target);
  if (track) {
    track.dead = true;
    track.streamOpen = false;
    track.streamCount = 0;
    if (w.state.subOwner?.id === track.id) w.state.subOwner = null;
  }
}

export default test<Act, State, { sessions: typeof sessions }>({
  id: "mcp-http-sessions",
  maxSteps: 16,
  concurrency: 2,
  hosts: { sessions },
  state: (): State => ({
    sessions: [],
    clock: 0,
    writes: { alice: 0, bob: 0 },
    subOwner: null,
  }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "create", client: "alice" }, 2),
      choice<Act>({ op: "create", client: "bob" }, 2),
      choice<Act>({ op: "resolve", client: "alice", target: "alice" }, 2),
      choice<Act>({ op: "resolve", client: "bob", target: "bob" }, 2),
      choice<Act>({ op: "resolve", client: "bob", target: "alice" }, 1),
      choice<Act>({ op: "resolve", client: "alice", target: "bob" }, 1),
      choice<Act>({ op: "delete", target: "alice" }, 1),
      choice<Act>({ op: "delete", target: "bob" }, 1),
      choice<Act>({ op: "advance", by: 600 }, 2),
      choice<Act>({ op: "advance", by: 1001 }, 2),
      choice<Act>({ op: "attach", target: "alice" }, 1),
      choice<Act>({ op: "attach", target: "bob" }, 1),
      choice<Act>({ op: "closeStreams", target: "alice" }, 1),
      choice<Act>({ op: "closeStreams", target: "bob" }, 1),
      choice<Act>({ op: "bindSub", target: "alice" }, 1),
      choice<Act>({ op: "bindSub", target: "bob" }, 1),
      choice<Act>({ op: "broadcastSub" }, 2),
      choice<Act>({ op: "broadcastGeneral" }, 1),
      choice<Act>({ op: "closeSession", target: "alice" }, 1),
      choice<Act>({ op: "closeSession", target: "bob" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.sessions.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    if (replyLifecycle(w, sent.action, r)) return;
    replyStreamOps(w, sent.action, r);
  },
  check(w) {
    const snap = w.snapshots.sessions;
    expect(snap.size <= MAX_SESSIONS, "session-count-within-bound").toEqual(true);
    expect(snap.writes, "stream-writes-match-broadcasts").toEqual(w.state.writes);
    expect(snap.subOwner, "subscription-owner").toEqual(expectedOwnerClient(w));
    for (const track of w.state.sessions) {
      const live = snap.liveIds.includes(track.id);
      if (track.dead) {
        expect(live, "closed-session-stays-closed").toEqual(false);
      } else {
        const expired = w.state.clock - track.lastOkAt >= IDLE_MS && !track.streamOpen;
        expect(live, "idle-expiry-owner-clock-only").toEqual(!expired);
      }
    }
  },
});
