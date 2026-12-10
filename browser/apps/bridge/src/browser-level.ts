// The bridge's own browser-level CDP WebSocket session to Chrome. Isolated browser contexts
// (Target.createBrowserContext / disposeBrowserContext / createTarget with a browserContextId)
// are browser-level commands: Chrome refuses them on every session an extension can open
// (-32000 "Not allowed" on tab sessions), and no in-browser JS context may open this socket
// either -- the DevTools endpoint rejects their Origin. A Node client sends no Origin, so the
// bridge holds the session and both the local CDP endpoint and the extension's delegated
// calls (cdp.browserLevel executor messages) run over it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket, type RawData } from "ws";
import { dataDirectory } from "./paths.js";

type Json = Record<string, unknown>;

const COMMAND_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;

/** Answers one browser-level command the extension delegated over the executor socket. */
export async function answerBrowserLevel(
  session: BrowserLevelSession,
  socket: WebSocket,
  message: Json,
): Promise<void> {
  const id = String(message.id ?? "");
  try {
    const method = String(message.method ?? "");
    const params = (message.params ?? {}) as Json;
    const { sessionId: rawSessionId, ...rest } = params;
    const sessionId = typeof rawSessionId === "string" ? rawSessionId : undefined;
    const result = await session.command(method, rest, sessionId);
    send(socket, { kind: "cdp.result", id, result: result ?? {} });
  } catch (error) {
    send(socket, {
      kind: "cdp.result",
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function send(socket: WebSocket, message: unknown): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

/** One persistent browser-level WebSocket session, reconnected lazily after any drop. */
export class BrowserLevelSession {
  private socket: WebSocket | undefined;
  private url: string | undefined;
  private seq = 0;
  private readonly pending = new Map<
    number,
    {
      method: string;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  /** Target.createBrowserContext on the browser session. */
  async createBrowserContext(): Promise<string> {
    const result = (await this.command("Target.createBrowserContext", {})) as Json | undefined;
    if (!result?.browserContextId) throw new Error("Chrome returned no context id");
    return String(result.browserContextId);
  }

  /** Target.disposeBrowserContext on the browser session. */
  async disposeBrowserContext(browserContextId: string): Promise<void> {
    await this.command("Target.disposeBrowserContext", { browserContextId });
  }

  /**
   * Target.attachToTarget (flatten) on the browser session: the session id commands for a
   * context-created target run under. Extensions cannot attach to those targets at all
   * ("Cannot attach to this target"), so the flat session is the only way in.
   */
  async attachToTarget(targetId: string): Promise<string> {
    const result = (await this.command("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId?: unknown } | undefined;
    if (typeof result?.sessionId !== "string" || !result.sessionId)
      throw new Error("Chrome returned no session id for the isolated target");
    return result.sessionId;
  }

  /** Target.detachFromTarget on the browser session; failures are the caller's to ignore. */
  async detachFromTarget(sessionId: string): Promise<void> {
    await this.command("Target.detachFromTarget", { sessionId });
  }

  /** One command on the browser session; `sessionId` rides along for flat target sessions. */
  async command(method: string, params: Json, sessionId?: string): Promise<unknown> {
    if (!method) throw this.unavailable();
    const socket = await this.sessionSocket();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `ISOCTX_BROWSER_LEVEL_TIMEOUT: ${method} was not answered on the browser session in 30s`,
          ),
        );
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, {
        method,
        timer,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Drops the socket (tests, shutdown); pending calls reject instead of hanging. */
  close(): void {
    this.socket?.close();
  }

  private unavailable(): Error {
    return new Error(
      "ISOCTX_BROWSER_SESSION_UNAVAILABLE: isolated contexts need a browser-level CDP session " +
        "for Target.createBrowserContext/disposeBrowserContext/createTarget, which Chrome refuses " +
        "on extension tab sessions (-32000); no browser endpoint is configured for the bridge " +
        "(launch Chrome with --remote-debugging-port or set BROWSERKIT_BROWSER_WS_URL)",
    );
  }

  private async sessionSocket(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return this.socket;
    const url = await this.resolveUrl();
    if (!url) throw this.unavailable();
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.on("message", (raw) => this.onMessage(raw));
    socket.on("close", () => this.drop(socket));
    socket.on("error", () => this.drop(socket));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(this.unavailable()), CONNECT_TIMEOUT_MS);
      socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (error: Error) => {
        clearTimeout(timer);
        this.drop(socket);
        reject(
          new Error(
            `ISOCTX_BROWSER_SESSION_UNAVAILABLE: could not connect to the browser CDP endpoint (${String(error)})`,
          ),
        );
      });
    });
    return socket;
  }

  private drop(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    // A cached endpoint from file discovery may be stale after a Chrome restart; an
    // explicitly configured one stays.
    if (!process.env.BROWSERKIT_BROWSER_WS_URL) this.url = undefined;
    const error = this.unavailable();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private onMessage(raw: RawData): void {
    let message: Json;
    try {
      message = JSON.parse(String(raw)) as Json;
    } catch {
      return;
    }
    const id = Number(message?.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    const error = message.error as Json | undefined;
    if (error)
      pending.reject(
        new Error(
          `${pending.method} failed on the browser session: ${String(error.message ?? "unknown error")}` +
            (error.code !== undefined ? ` (code ${String(error.code)})` : ""),
        ),
      );
    else pending.resolve(message.result ?? {});
  }

  /**
   * The browser endpoint: BROWSERKIT_BROWSER_WS_URL when set (harnesses and daemon-launched
   * Chrome inject it), else the DevToolsActivePort of the bridge's own profile when that
   * Chrome was launched with a debugging port. Undefined when neither is available.
   */
  private async resolveUrl(): Promise<string | undefined> {
    if (this.url) return this.url;
    const fromEnv = process.env.BROWSERKIT_BROWSER_WS_URL?.trim();
    if (fromEnv) {
      this.url = fromEnv;
      return fromEnv;
    }
    try {
      const activePort = await readFile(
        join(dataDirectory(), "profile", "DevToolsActivePort"),
        "utf8",
      );
      const port = Number(activePort.split("\n")[0]);
      if (!Number.isInteger(port) || port <= 0) return undefined;
      const reply = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!reply.ok) return undefined;
      const version = (await reply.json()) as { webSocketDebuggerUrl?: unknown };
      if (typeof version.webSocketDebuggerUrl === "string" && version.webSocketDebuggerUrl) {
        this.url = version.webSocketDebuggerUrl;
        return this.url;
      }
    } catch {
      // No port file (Chrome launched without one): fall through to unavailable.
    }
    return undefined;
  }
}
