import type { RoutineRecord } from "@graft/domain";

// Named routine slots and `automation_create`.
//
// A slot is a routine's title within its chat: creating a routine with `slot: true` (or through
// `automation_create`) replaces the live routine of the same title instead of adding a second one,
// so an agent or a script that sets the same automation up twice leaves exactly one. A replace is
// clean: options the new call leaves out are cleared, not kept from the old routine.
//
// `automation_create` takes a trigger and a delivery in plain terms and turns them into the
// routine fields the scheduler already runs:
// - trigger {kind: 'email', from?, subject?}: new Agent Inbox mail matching both (no model call).
// - trigger {kind: 'page', url, type?}: a response on a tab the user keeps open (listen).
// - trigger {kind: 'check', check}: any no-model browser check.
// - trigger {kind: 'agent'} (default): the agent itself runs the instruction on the schedule.
// - deliver {push: url}: POSTs the result to a push endpoint (ntfy-style URL) instead of waking
//   the agent; {push, agent: true} does both.

export type AutomationTrigger =
  | { kind: "email"; from?: string; subject?: string }
  | { kind: "page"; url: string; type?: string }
  | { kind: "check"; check: string }
  | { kind: "agent" };

const DEFAULT_SCHEDULE = { kind: "interval", everyMinutes: 5 } as const;

/** The create_routine arguments an automation stands for. */
export function automationArgs(input: Record<string, unknown>): Record<string, unknown> {
  const trigger = parseTrigger(input.trigger);
  const rest = { ...input };
  delete rest.trigger;
  delete rest.deliver;
  const args: Record<string, unknown> = {
    ...rest,
    schedule: input.schedule ?? DEFAULT_SCHEDULE,
    ...triggerFields(trigger, String(input.title ?? "")),
    ...deliverFields(input.deliver),
  };
  return args;
}

function triggerFields(trigger: AutomationTrigger, title: string): Record<string, unknown> {
  switch (trigger.kind) {
    case "email":
      return { check: emailCheck(trigger, title), effect: "read" };
    case "page":
      return {
        listen: { url: trigger.url, ...(trigger.type ? { type: trigger.type } : {}) },
        check: "response?.body ?? true",
      };
    case "check":
      return { check: trigger.check };
    case "agent":
      return {};
  }
}

/** A no-model check: new Agent Inbox mail since its last run, filtered by sender and subject. */
export function emailCheck(trigger: { from?: string; subject?: string }, title: string): string {
  const key = `automation:${title.toLowerCase().replace(/\s+/g, "-").slice(0, 60)}`;
  const from = JSON.stringify((trigger.from ?? "").toLowerCase());
  const subject = JSON.stringify((trigger.subject ?? "").toLowerCase());
  return [
    `const r = await bu.inbox.watch(${JSON.stringify(key)});`,
    `const m = (r?.messages ?? []).filter((x) => String(x.from).toLowerCase().includes(${from}) && String(x.subject).toLowerCase().includes(${subject}));`,
    "m.length ? m : false",
  ].join("\n");
}

function deliverFields(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  const deliver = asObject(value, "deliver must be {push: url, agent?: boolean}.");
  if (typeof deliver.push !== "string" || !deliver.push.trim())
    throw new Error("deliver.push must be the http(s) URL that sends the push notification.");
  return { webhook: deliver.push.trim(), webhookOnly: deliver.agent !== true };
}

export function parseTrigger(value: unknown): AutomationTrigger {
  if (value === undefined || value === null) return { kind: "agent" };
  const input = asObject(value, "trigger must be an object with a kind.");
  const text = (key: string) => (typeof input[key] === "string" ? input[key].trim() : "");
  switch (input.kind) {
    case "email":
      return { kind: "email", from: text("from"), subject: text("subject") };
    case "page":
      if (!text("url")) throw new Error("trigger.url is required for a page trigger.");
      return { kind: "page", url: text("url"), ...(text("type") ? { type: text("type") } : {}) };
    case "check":
      if (!text("check")) throw new Error("trigger.check is required for a check trigger.");
      return { kind: "check", check: text("check") };
    case "agent":
      return { kind: "agent" };
    default:
      throw new Error("trigger.kind must be email, page, check or agent.");
  }
}

/** The live routine in this chat that holds the slot (its title), if any. */
export function findSlot(
  routines: readonly RoutineRecord[],
  title: unknown,
): RoutineRecord | undefined {
  const wanted = typeof title === "string" ? title.trim().toLowerCase() : "";
  if (!wanted) return undefined;
  return routines.find(
    (routine) => !routine.deletedAt && routine.title.trim().toLowerCase() === wanted,
  );
}

/** update_routine arguments that replace the slot's routine with the new definition. */
export function slotReplaceArgs(
  current: RoutineRecord,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...args,
    routineId: current.routineId,
    expectedRevision: current.revision,
    enabled: true,
    check: args.check ?? null,
    checkShell: args.checkShell ?? null,
    listen: args.listen ?? null,
    sites: args.sites ?? [],
    webhook: args.webhook ?? null,
    webhookOnly: args.webhookOnly ?? false,
  };
}

function asObject(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}
