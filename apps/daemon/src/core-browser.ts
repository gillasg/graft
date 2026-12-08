import { randomUUID } from "node:crypto";
import { CoreBrowserRunRequestSchema, CoreBrowserRunResultSchema } from "@graft/protocol";
import { join } from "node:path";
import {
  cellWorkspaceCall,
  createGraftHostHandler,
  sessionChatId,
  siteMapperRequest,
} from "@graft/pi-adapter";
import type { ModelLike } from "@browserkit/tools/site-to-api";
import { exportCookiesToFile } from "@browserkit/tools/cookie-export";
import { WebSocket } from "ws";
import type { BrowserControlService } from "./browser-control-service.js";
import { pin } from "./core-browsers.js";

// `graft repl`, and every command that needs the browser, run browser code in the user's Chrome
// through the same executor as browser_code. The CLI gets the cell's own value and output back
// (not the model-facing summary), so it can print exactly what browserkit prints.

const DEFAULT_TIMEOUT_MS = 60_000;
/** A cookie file export's cell deadline when the client gives none, and the grace on top. */
const EXPORT_TIMEOUT_MS = 30_000;
const EXPORT_GRACE_MS = 10_000;

/** Settles with the promise, or with a COOKIE_EXPORT_TIMEOUT error once `ms` pass. */
export function withDeadline(work: Promise<Cell>, ms: number, onExpire: () => void): Promise<Cell> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<Cell>((resolve) => {
    timer = setTimeout(() => {
      onExpire();
      resolve({
        error: "COOKIE_EXPORT_TIMEOUT",
        detail: `the browser did not return the cookie list within ${Math.round(ms / 1000)} s; nothing was written. Reload the Graft extension in chrome://extensions so it matches the daemon, then retry`,
      });
    }, ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}
const MAX_OUTPUT = 200_000;

/** The daemon's own model, as one tool-calling completion (the same one `graft find` uses). */
export interface CellModelHost {
  modelCompleteTools(context: {
    systemPrompt: string;
    messages: Record<string, unknown>[];
    tools: Record<string, unknown>[];
  }): Promise<Record<string, unknown>>;
}

interface Cell {
  value?: unknown;
  output?: string;
  error?: string;
  detail?: string;
}

export function handleBrowserRun(
  socket: WebSocket,
  candidate: unknown,
  browser: BrowserControlService,
  directory: string,
  modelHost?: CellModelHost,
): boolean {
  const request = CoreBrowserRunRequestSchema.safeParse(candidate);
  if (!request.success) return rejectInvalid(socket, candidate, request.error.issues);
  const { requestId, session, cookieExport } = request.data;
  const named = request.data.browser;
  const controller = new AbortController();
  const runCell = (
    chatId: string,
    code: string,
    timeoutMs: number,
    raw?: { domain: string },
  ): Promise<Cell> =>
    (named ? pin(browser, directory, chatId, named) : Promise.resolve())
      .then(() =>
        browser.execute(
          chatId,
          `cli-${randomUUID()}`,
          {
            codeCell: {
              code,
              timeoutMs,
              ownerTitle: "Session · " + session,
              space: "window",
              onCall: cliCall(chatId, join(directory, "workspaces", chatId), modelHost),
              onProgress: () => undefined,
              ...(raw ? { cookieExport: raw } : {}),
            },
          },
          controller.signal,
        ),
      )
      .then(parseCell);
  const chatId = sessionChatId("external", session);
  const done = track(socket, browser, chatId, controller);
  // A cookie file export: the raw list stays in this process and only `{ count, path }` answers.
  // It always answers within its own deadline: a cell the browser never picks up or never
  // finishes is aborted and the client hears why, instead of waiting with no output.
  const exportDeadline = (request.data.timeoutMs ?? EXPORT_TIMEOUT_MS) + EXPORT_GRACE_MS;
  const answer: Promise<Cell> = cookieExport
    ? withDeadline(
        exportCookiesToFile(cookieExport, (run, raw) =>
          runCell(chatId, String(run.code), Number(run.timeoutMs), raw).then((cell): Json =>
            cell.error
              ? { error: cell.detail ? `${cell.error}: ${cell.detail}` : cell.error }
              : { value: cell.value },
          ),
        ).then((result) =>
          typeof result.error === "string"
            ? { error: result.error }
            : { value: { count: result.count, path: result.path } },
        ),
        exportDeadline,
        () => controller.abort(),
      )
    : runCell(chatId, request.data.code, request.data.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  void answer
    .catch((error: unknown): Cell => ({ error: messageOf(error) }))
    .then((cell) => {
      try {
        reply(socket, requestId, cell);
      } catch (error) {
        // A reply the schema refuses must still answer, or the client waits with no output.
        reply(socket, requestId, { error: "INTERNAL", detail: messageOf(error) });
      }
    })
    .catch(() => undefined)
    .finally(done);
  return true;
}

type Json = Record<string, unknown>;

type Running = { chatId: string; controller: AbortController };
const running = new WeakMap<WebSocket, Set<Running>>();

/**
 * A cell runs only while its client is connected. When `graft repl` is cancelled or its socket
 * drops mid-cell, the cell is cancelled, its realm reset and the session's tabs closed, as a timed-out
 * cell does, instead of driving Chrome for another minute and leaving its tabs open.
 */
function track(
  socket: WebSocket,
  browser: BrowserControlService,
  chatId: string,
  controller: AbortController,
): () => void {
  let cells = running.get(socket);
  if (!cells) {
    const set = new Set<Running>();
    cells = set;
    running.set(socket, set);
    socket.once("close", () => abandon(browser, set));
  }
  const entry = { chatId, controller };
  cells.add(entry);
  return () => void running.get(socket)?.delete(entry);
}

function abandon(browser: BrowserControlService, cells: Set<Running>): void {
  const chats = new Set<string>();
  for (const cell of cells) {
    cell.controller.abort();
    chats.add(cell.chatId);
  }
  cells.clear();
  for (const chatId of chats)
    void browser
      .execute(chatId, `cli-release-${randomUUID()}`, { release: true, reset: true, tidy: true })
      .catch(() => undefined);
}

// A run request the schema refuses still gets an answer naming what was wrong, so the client
// never waits on a frame that was silently dropped.
function rejectInvalid(
  socket: WebSocket,
  candidate: unknown,
  issues: readonly { path: PropertyKey[]; message: string }[],
): boolean {
  const message = candidate as { kind?: unknown; requestId?: unknown } | null;
  if (typeof message !== "object" || message === null || message.kind !== "core.browser.run")
    return false;
  const requestId = message.requestId;
  if (typeof requestId !== "string" || !UUID.test(requestId)) return true;
  const detail = issues
    .map((issue) => `${issue.path.map(String).join(".") || "request"}: ${issue.message}`)
    .join("; ");
  reply(socket, requestId, { error: "INVALID_INPUT", detail });
  return true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What a CLI cell may ask the daemon for: site notes, abilities, site APIs, learned hints and
// sign-ins, as a chat's cells do, plus workspace files and upload checks rooted in the session's
// own workspace folder, so artifact() and page.upload() work from `graft repl` as in a chat. `page`
// and `browser` reuse the daemon's default model for page.act / page.observe / page.extract, which
// used to answer NEEDS_MODEL in the CLI and work only inside a chat.
export function cliCall(
  chatId: string,
  workspace: string,
  modelHost?: CellModelHost,
): (call: unknown) => Promise<unknown> {
  const model = modelHost
    ? (): Promise<ModelLike> => Promise.resolve(cellModel(modelHost))
    : undefined;
  const host = createGraftHostHandler({
    source: "external",
    siteMapper: (request) => siteMapperRequest(chatId, request),
    extra: (request) => cellWorkspaceCall(request, workspace),
    ...(model ? { model } : {}),
  });
  return (call) =>
    host(call, { source: "external", scope: chatId }) ?? Promise.resolve({ error: "UNSUPPORTED" });
}

/** The daemon's model as the host's fast model: one tool-calling completion, already metered. */
function cellModel(modelHost: CellModelHost): ModelLike {
  return {
    complete: (context) =>
      modelHost.modelCompleteTools({
        systemPrompt: context.systemPrompt,
        messages: context.messages as Record<string, unknown>[],
        tools: context.tools as Record<string, unknown>[],
      }) as Promise<never>,
  };
}

function parseCell(output: string): Cell {
  try {
    const cell = JSON.parse(output) as Cell;
    return {
      ...(cell.value !== undefined ? { value: cell.value } : {}),
      ...(cell.output ? { output: cell.output.slice(0, MAX_OUTPUT) } : {}),
      ...(cell.error ? { error: cell.error.slice(0, 20_000) } : {}),
      ...(cell.detail ? { detail: cell.detail.slice(0, 20_000) } : {}),
    };
  } catch {
    return { error: "The browser returned an unreadable answer." };
  }
}

function reply(socket: WebSocket, requestId: string, cell: Cell): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify(
      CoreBrowserRunResultSchema.parse({ kind: "core.browser.result", requestId, ...cell }),
    ),
  );
}

export function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 20_000);
}
