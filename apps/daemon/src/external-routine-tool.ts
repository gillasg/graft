import { failingRoutines, lastRunOf, runRoutineNow } from "./routine-run-status.js";
import { randomUUID } from "node:crypto";
import type { GraftProductStore, ChatId, RoutineRecord } from "@graft/domain";
import { exploreForRoutine } from "@graft/pi-adapter";
import {
  inferRoutineEffect,
  optionalBoolean,
  parseEffect,
  assertWebhookResolves,
  parseWebhook,
} from "./routine-fields.js";
import { optionalListen } from "./routine-listen.js";
import { nextRoutineOccurrence, parseRoutineSchedule } from "./routine-schedule.js";

// Routines for outside agents (the CLI and MCP). A routine created this way lives in a chat that
// the same caller created (origin cli or mcp); its alerts go to Graft's UI only, never back to the
// caller. Pause and delete are limited to routines whose chat has the caller's own origin, so an
// outside agent cannot manage the user's routines. The user can always manage everything in Graft.

export const EXTERNAL_ROUTINE_TOOL = {
  name: "routine",
  description:
    "Create, list, pause, delete or run now a Graft routine (a scheduled agent task). Its alerts appear in Graft, not in this session. Only routines whose chat this origin created are listed or changed; run and failing see every routine. list shows each one's last run (state, error).",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "list", "pause", "delete", "run", "failing"],
      },
      routineId: { type: "string", maxLength: 100 },
      chatId: { type: "string", maxLength: 100 },
      title: { type: "string", maxLength: 120 },
      instruction: { type: "string", maxLength: 20_000 },
      schedule: {
        description: 'A schedule object, or text such as "every 15 minutes" or "daily at 09:00".',
        anyOf: [{ type: "string", maxLength: 200 }, { type: "object" }],
      },
      check: {
        type: "string",
        maxLength: 20_000,
        description:
          "Optional browser_code that runs first; the agent run happens only when it returns true.",
      },
      listen: {
        type: "object",
        additionalProperties: false,
        description:
          "Live watcher: react to matching responses on an open tab instead of only on the timer.",
        properties: {
          url: { type: "string", minLength: 1, maxLength: 2000 },
          type: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
      sites: {
        type: "array",
        items: { type: "string", maxLength: 200 },
        maxItems: 10,
        description: "Only these sites during the routine's own run.",
      },
      webhook: {
        type: "string",
        maxLength: 2000,
        description:
          "POST {id, routineId, title, value, firedAt} here when the check passes. Needs a check.",
      },
      webhookSecret: {
        type: "string",
        maxLength: 200,
        description:
          "Adds X-Graft-Signature: t=<unix>,v1=<hex HMAC-SHA256 of t.body> so the receiver can verify and reject an old delivery.",
      },
      webhookOnly: {
        type: "boolean",
        description: "Deliver the webhook and do not start the agent.",
      },
      browser: {
        type: "string",
        maxLength: 80,
        description: "Connected Chrome profile name. The check and the run stay on that browser.",
      },
      effect: { type: "string", enum: ["read", "write", "irreversible"] },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

type Origin = "cli" | "mcp";

export interface ExternalRoutineOptions {
  store: Pick<
    GraftProductStore,
    | "createRoutine"
    | "listRoutines"
    | "getRoutine"
    | "updateRoutine"
    | "deleteRoutine"
    | "listRoutineRuns"
    | "createManualRoutineRun"
  >;
  createChat(title: string, origin: Origin): Promise<{ chatId: ChatId }>;
  getChat(chatId: ChatId): { origin?: string } | undefined;
  /** The tool call's session: "mcp" or "cli". */
  session: string;
  args: Record<string, unknown>;
  /** Pins `browser` (a connected profile name) onto the routine's chat and returns its id. */
  resolveBrowser?: (name: string, chatId: ChatId) => Promise<string>;
}

export async function runExternalRoutine(options: ExternalRoutineOptions): Promise<unknown> {
  const origin: Origin = options.session === "mcp" ? "mcp" : "cli";
  const action = requiredString(options.args.action, "action");
  if (action === "create") return create(options, origin);
  if (action === "list") return list(options, origin);
  if (action === "pause") return pause(options, origin);
  if (action === "delete") return remove(options, origin);
  if (action === "run") return runNow(options);
  if (action === "failing") return failingRoutines(options.store);
  throw new Error(`action must be create, list, pause, delete, run or failing`);
}

async function create(options: ExternalRoutineOptions, origin: Origin): Promise<unknown> {
  const instruction = requiredString(options.args.instruction, "instruction");
  const title = optionalString(options.args.title).slice(0, 120) || instruction.slice(0, 60);
  const check = optionalString(options.args.check) || null;
  const checkShell = optionalString(options.args.checkShell) || null;
  const listen = optionalListen(options.args.listen);
  const now = new Date();
  const schedule = parseRoutineSchedule(
    scheduleValue(options.args.schedule),
    now,
    check || checkShell || listen ? 1 : 5,
  );
  const sites = sitesOf(options.args.sites);
  const chatId = await chatFor(options, origin);
  const browserName = optionalString(options.args.browser).trim();
  const requiredBrowserInstanceId = browserName
    ? await browserFor(options, browserName, chatId)
    : null;
  await assertWebhookResolves(options.args.webhook);
  const webhook = parseWebhook(options.args.webhook, options.args.webhookSecret, null);
  const webhookOnly = optionalBoolean(options.args.webhookOnly, "webhookOnly", false);
  const timestamp = now.toISOString();
  const routineId = randomUUID();
  const saved = options.store.createRoutine({
    routineId,
    chatId,
    title,
    instruction,
    check,
    checkShell,
    sites,
    listen,
    schedule,
    nextDueAt: nextRoutineOccurrence(schedule, now, routineId),
    requiredBrowserInstanceId,
    webhook,
    webhookOnly,
    effect: inferRoutineEffect({
      title,
      instruction,
      check,
      webhookOnly,
      override: parseEffect(options.args.effect),
    }),
    enabled: true,
    deletedAt: null,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  exploreForRoutine([title, instruction, JSON.stringify(check ?? "")].join(" "));
  return project(saved);
}

async function chatFor(options: ExternalRoutineOptions, origin: Origin): Promise<ChatId> {
  const given = optionalString(options.args.chatId);
  if (!given) {
    const chat = await options.createChat(
      String(options.args.title ?? "Routine").slice(0, 120),
      origin,
    );
    return chat.chatId;
  }
  const chatId = given as ChatId;
  const chat = options.getChat(chatId);
  if (!chat) throw new Error(`No chat ${given}`);
  if (chat.origin !== origin)
    throw new Error(
      `Chat ${given} was not created by ${origin}; create the routine in a new chat (omit chatId) or let the user add it in Graft.`,
    );
  return chatId;
}

function list(options: ExternalRoutineOptions, origin: Origin): unknown[] {
  return options.store
    .listRoutines()
    .filter((routine) => !routine.deletedAt && options.getChat(routine.chatId)?.origin === origin)
    .map((routine) => {
      const lastRun = lastRunOf(options.store, routine.routineId);
      return { ...project(routine), ...(lastRun ? { lastRun } : {}) };
    });
}

/** Any live routine can be run on demand: a run is what its schedule would start anyway. */
function runNow(options: ExternalRoutineOptions): unknown {
  const routineId = requiredString(options.args.routineId, "routineId");
  const routine = options.store.getRoutine(routineId);
  if (!routine || routine.deletedAt) throw new Error(`No routine ${routineId}`);
  if (!routine.enabled) throw new Error(`Routine ${routineId} is paused; resume it first.`);
  return runRoutineNow(options.store, routine);
}

function pause(options: ExternalRoutineOptions, origin: Origin): unknown {
  const routine = owned(options, origin);
  if (!routine.enabled) return project(routine);
  return project(
    options.store.updateRoutine(
      routine.routineId,
      routine.revision,
      {
        title: routine.title,
        instruction: routine.instruction,
        check: routine.check ?? null,
        checkShell: routine.checkShell ?? null,
        sites: routine.sites ?? [],
        listen: routine.listen ?? null,
        schedule: routine.schedule,
        requiredBrowserInstanceId: routine.requiredBrowserInstanceId ?? null,
        webhook: routine.webhook ?? null,
        webhookOnly: routine.webhookOnly === true,
        effect: routine.effect ?? "write",
        enabled: false,
        nextDueAt: null,
      },
      new Date().toISOString(),
    ),
  );
}

function remove(options: ExternalRoutineOptions, origin: Origin): unknown {
  const routine = owned(options, origin);
  options.store.deleteRoutine(routine.routineId, routine.revision, new Date().toISOString());
  return { routineId: routine.routineId, deleted: true };
}

function owned(options: ExternalRoutineOptions, origin: Origin): RoutineRecord {
  const routineId = requiredString(options.args.routineId, "routineId");
  const routine = options.store.getRoutine(routineId);
  if (!routine || routine.deletedAt) throw new Error(`No routine ${routineId}`);
  if (options.getChat(routine.chatId)?.origin !== origin)
    throw new Error(
      `Routine ${routineId} was not created by ${origin}; the user manages it in Graft Settings.`,
    );
  return routine;
}

function project(routine: RoutineRecord): Record<string, unknown> {
  return {
    routineId: routine.routineId,
    chatId: routine.chatId,
    title: routine.title,
    instruction: routine.instruction,
    schedule: routine.schedule,
    nextDueAt: routine.nextDueAt,
    enabled: routine.enabled,
    sites: routine.sites ?? [],
    check: Boolean(routine.check),
    ...(routine.listen ? { listen: routine.listen } : {}),
    ...(routine.webhook ? { webhook: routine.webhook.url } : {}),
    ...(routine.webhookOnly ? { webhookOnly: true } : {}),
    effect: routine.effect,
    ...(routine.requiredBrowserInstanceId
      ? { requiredBrowserInstanceId: routine.requiredBrowserInstanceId }
      : {}),
    createdAt: routine.createdAt,
  };
}

async function browserFor(
  options: ExternalRoutineOptions,
  name: string,
  chatId: ChatId,
): Promise<string> {
  if (!options.resolveBrowser) throw new Error("This daemon cannot pin a browser by name.");
  return options.resolveBrowser(name, chatId);
}

function sitesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))].slice(0, 10);
}

/** Text schedules for CLI/MCP callers; objects go to parseRoutineSchedule as they are. */
function scheduleValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim().toLowerCase();
  const every = /^every\s+(\d+)\s*(minute|minutes|min|hour|hours|h)$/.exec(text);
  if (every) {
    const minutes = Number(every[1] ?? 0) * ((every[2] ?? "").startsWith("h") ? 60 : 1);
    return { kind: "interval", everyMinutes: minutes };
  }
  // "at 2026-11-02T10:00:00+05:30" or "once at …": one run at that moment.
  const once = /^(?:once\s+)?at\s+(\d{4}-\d\d-\d\dt\S+)$/.exec(text);
  if (once) return { kind: "once", atUtc: value.trim().replace(/^(?:once\s+)?at\s+/i, "") };
  const daily = /^(?:daily|every day)(?:\s+at\s+([0-2]?\d:[0-5]\d))?$/.exec(text);
  if (daily)
    return {
      kind: "calendar",
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      localTime: daily[1]?.padStart(5, "0") ?? "09:00",
    };
  return value;
}

function requiredString(value: unknown, name: string): string {
  const text = optionalString(value).trim();
  if (!text) throw new Error(`${name} is required`);
  return text;
}

function optionalString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
