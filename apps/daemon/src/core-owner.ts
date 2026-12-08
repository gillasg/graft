import { connect, createServer, type Server, type Socket } from "node:net";
import { existsSync, readFileSync, statSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_PROTOCOL_VERSION } from "@graft/protocol";
import { STORE_SCHEMA_VERSION } from "@graft/store";

// The single-owner socket of a data directory. The owner answers every connection with one hello
// line (pid, protocol, store schema, build time), so a starting daemon can tell three owners apart:
// - an older build that can safely hand over: it is asked to yield, shuts down cleanly, and the new
//   daemon claims the socket (version-aware takeover; never onto a newer store schema);
// - a stalled owner whose event loop never answers: its pid (from core-connection.json) is ended
//   so a hung daemon cannot hold the directory forever (stall guard);
// - a live owner of the same or a newer build: the start is refused (EADDRINUSE).
// While running, a socket file removed from under the owner (a temp cleaner, a stray rm) is bound
// again, so the next start still sees a live owner (dead-socket survival).

export interface OwnerIdentity {
  pid: number;
  protocol: string;
  schema: number;
  build: number;
}

export interface OwnerOptions {
  /** Called when a newer build asks this owner to step down; it should shut down cleanly. */
  onYield?: () => void;
  /** How long a connected owner may take to say hello before it counts as stalled. */
  stallMs?: number;
  /** How long to wait for a yielding or ended owner to free the socket. */
  releaseMs?: number;
  /** This daemon's identity (tests). */
  identity?: OwnerIdentity;
  /** How often to check that the socket file is still there. */
  reviveMs?: number;
}

export function ownIdentity(): OwnerIdentity {
  let build = 0;
  try {
    build = Math.floor(statSync(fileURLToPath(import.meta.url)).mtimeMs);
  } catch {
    // An unreadable build stamp makes this daemon the oldest: it never takes over.
  }
  return {
    pid: process.pid,
    protocol: `${SUPPORTED_PROTOCOL_VERSION.major}.${SUPPORTED_PROTOCOL_VERSION.minor}`,
    schema: STORE_SCHEMA_VERSION,
    build,
  };
}

/** Whether `self` may ask `owner` to step down: a newer build that does not downgrade the store. */
export function mayTakeOver(self: OwnerIdentity, owner: OwnerIdentity): boolean {
  if (self.schema < owner.schema) return false;
  const [selfMajor, selfMinor] = self.protocol.split(".").map(Number);
  const [ownerMajor, ownerMinor] = owner.protocol.split(".").map(Number);
  if (selfMajor !== ownerMajor) return (selfMajor ?? 0) > (ownerMajor ?? 0);
  if (selfMinor !== ownerMinor) return (selfMinor ?? 0) > (ownerMinor ?? 0);
  return self.schema > owner.schema || self.build > owner.build;
}

type Probe =
  | { kind: "none" }
  | { kind: "silent" }
  | { kind: "stalled" }
  | { kind: "owner"; identity: OwnerIdentity; socket: Socket };

/** Connects and reads the owner's hello. The socket stays open only for an owner that answered. */
export function probeOwner(address: string, stallMs: number): Promise<Probe> {
  return new Promise((resolveProbe) => {
    const socket = connect(address);
    let buffer = "";
    let connected = false;
    let settled = false;
    const finish = (probe: Probe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (probe.kind !== "owner") socket.destroy();
      resolveProbe(probe);
    };
    const timer = setTimeout(
      () => finish(connected ? { kind: "stalled" } : { kind: "none" }),
      stallMs,
    );
    timer.unref?.();
    socket.once("connect", () => (connected = true));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const identity = parseHello(buffer.slice(0, end));
      if (identity) finish({ kind: "owner", identity, socket });
      else finish({ kind: "silent" });
    });
    // An owner from before the hello closes the connection at once: it is alive, not stalled.
    socket.once("close", () => finish(connected ? { kind: "silent" } : { kind: "none" }));
    socket.once("error", () => finish({ kind: "none" }));
  });
}

function parseHello(line: string): OwnerIdentity | undefined {
  try {
    const value = JSON.parse(line) as Partial<OwnerIdentity> & { graft?: unknown };
    if (value.graft !== "core-owner") return undefined;
    if (typeof value.pid !== "number" || typeof value.protocol !== "string") return undefined;
    return {
      pid: value.pid,
      protocol: value.protocol,
      schema: Number(value.schema) || 0,
      build: Number(value.build) || 0,
    };
  } catch {
    return undefined;
  }
}

function inUse(message: string): Error {
  return Object.assign(new Error(`${message} (EADDRINUSE).`), { code: "EADDRINUSE" });
}

const pause = (ms: number) => new Promise((resolveLater) => setTimeout(resolveLater, ms));

async function released(address: string, releaseMs: number): Promise<boolean> {
  const deadline = Date.now() + releaseMs;
  while (Date.now() < deadline) {
    if ((await probeOwner(address, 500)).kind === "none") return true;
    await pause(100);
  }
  return false;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid a stalled owner wrote into core-connection.json, if it is another live process. */
function recordedPid(directory: string): number | undefined {
  try {
    const value = JSON.parse(readFileSync(join(directory, "core-connection.json"), "utf8")) as {
      pid?: unknown;
    };
    const pid = Number(value.pid);
    return Number.isInteger(pid) && pid > 1 && pid !== process.pid && alive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** Clears the way to `address`: a dead file is removed, an older or stalled owner is replaced. */
export async function clearOwner(
  directory: string,
  address: string,
  options: OwnerOptions = {},
): Promise<void> {
  const unix = process.platform !== "win32";
  if (unix && !existsSync(address)) return;
  const releaseMs = options.releaseMs ?? 10_000;
  const probe = await probeOwner(address, options.stallMs ?? 2_000);
  if (probe.kind === "silent") throw inUse("Another Graft core already owns the data directory");
  if (probe.kind === "owner")
    await replaceOlder(address, probe, options.identity ?? ownIdentity(), releaseMs);
  else if (probe.kind === "stalled") await replaceStalled(directory, address, releaseMs);
  if (unix) await unlink(address).catch(() => undefined);
}

async function replaceOlder(
  address: string,
  probe: Extract<Probe, { kind: "owner" }>,
  self: OwnerIdentity,
  releaseMs: number,
): Promise<void> {
  const owner = probe.identity;
  if (!mayTakeOver(self, owner)) {
    probe.socket.destroy();
    throw inUse(
      `Another Graft core (pid ${owner.pid}, protocol ${owner.protocol}) already owns the data directory`,
    );
  }
  probe.socket.end("yield\n");
  if (!(await released(address, releaseMs)))
    throw inUse(`The older Graft core (pid ${owner.pid}) did not hand over the data directory`);
}

async function replaceStalled(
  directory: string,
  address: string,
  releaseMs: number,
): Promise<void> {
  const pid = recordedPid(directory);
  if (pid === undefined) throw inUse("A stalled Graft core owns the data directory");
  process.stderr.write(`Graft daemon: replacing stalled core pid ${pid}\n`);
  process.kill(pid, "SIGTERM");
  if (await released(address, Math.min(releaseMs, 3_000))) return;
  if (alive(pid)) process.kill(pid, "SIGKILL");
  if (!(await released(address, releaseMs)))
    throw inUse(`The stalled Graft core (pid ${pid}) did not release the data directory`);
}

/** Listens on `address` as the owner. Returns a stop function. */
export async function serveOwner(
  address: string,
  options: OwnerOptions = {},
): Promise<() => Promise<void>> {
  const self = options.identity ?? ownIdentity();
  const hello = JSON.stringify({ graft: "core-owner", ...self }) + "\n";
  let yielded = false;
  const handle = (socket: Socket) => {
    socket.on("error", () => undefined);
    socket.setTimeout(5_000, () => socket.destroy());
    socket.write(hello);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      const asked = buffer.startsWith("yield");
      socket.destroy();
      if (!asked || yielded || !options.onYield) return;
      yielded = true;
      process.stderr.write("Graft daemon: a newer core asked to take over; shutting down\n");
      options.onYield();
    });
  };
  let server = await listen(address, handle);
  let stopped = false;
  const unix = process.platform !== "win32";
  const revive = unix
    ? setInterval(() => {
        if (stopped || existsSync(address)) return;
        // Our socket file is gone but we are alive: bind it again so the next start sees us.
        const old = server;
        void new Promise<void>((closed) => old.close(() => closed()))
          .then(() => (stopped ? undefined : listen(address, handle)))
          .then(
            (next) => {
              if (next) server = next;
            },
            () => undefined,
          );
      }, options.reviveMs ?? 15_000)
    : undefined;
  revive?.unref();
  return async () => {
    stopped = true;
    if (revive) clearInterval(revive);
    // On Unix, closing the server removes its own socket path; a second daemon that binds the
    // path afterwards must keep it. Do not unlink here: the window after close is exactly when a
    // new owner can appear.
    await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  };
}

function listen(address: string, handle: (socket: Socket) => void): Promise<Server> {
  const server = createServer(handle);
  return new Promise<Server>((resolveReady, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.off("error", reject);
      server.on("error", () => undefined);
      resolveReady(server);
    });
  });
}
