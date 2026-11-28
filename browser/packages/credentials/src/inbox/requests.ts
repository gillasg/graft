import { OsKeychain, type SecretStore } from "../keychain/index.js";
import { TIER_LABELS, permits, SEND_EFFECT, type InboxAction } from "./permissions.js";
import { AgentInbox, type SendRequest } from "./service.js";
import type { InboxRecord } from "./config.js";

// The Agent Inbox as agent code reaches it: `{inbox: {action, ...}}`. Codes and verification
// links never come this way (the engine types and opens them itself), and `send` arrives with
// `confirmed` only from the engine after the user approved that exact message.

export type InboxAgentAction = "status" | "list" | "search" | "read" | "watch" | "draft" | "send";

export interface InboxFields {
  query?: string;
  from?: string;
  limit?: number;
  days?: number;
  id?: string;
  key?: string;
  to?: string[] | string;
  subject?: string;
  body?: string;
  confirmed?: boolean;
}

export interface InboxRequest {
  inbox: InboxFields & { action: InboxAgentAction; inbox?: string };
}

const ACTIONS = new Set<string>(["status", "list", "search", "read", "watch", "draft", "send"]);

export function isInboxRequest(value: unknown): value is InboxRequest {
  const inner = (value as { inbox?: { action?: unknown } } | null)?.inbox;
  return Boolean(inner && typeof inner === "object" && ACTIONS.has(String(inner.action)));
}

export interface InboxStatus {
  address: string;
  tier: InboxRecord["tier"];
  permission: string;
  allows: InboxAction[];
  /** Send is always irreversible: it pauses for the user's go-ahead. */
  sendEffect: typeof SEND_EFFECT;
}

export function inboxStatus(record: InboxRecord): InboxStatus {
  const all: InboxAction[] = [
    "wait_code",
    "wait_link",
    "list",
    "search",
    "read",
    "watch",
    "draft",
    "send",
  ];
  return {
    address: record.address,
    tier: record.tier,
    permission: TIER_LABELS[record.tier],
    allows: all.filter((action) => permits(record.tier, action)),
    sendEffect: SEND_EFFECT,
  };
}

/** What a send would do, for the user's go-ahead: who, what, and the start of the body. */
export function sendPreview(request: { to?: string[] | string; subject?: string; body?: string }): {
  to: string[];
  subject: string;
  preview: string;
} {
  const to = (Array.isArray(request.to) ? request.to : [request.to ?? ""])
    .map(String)
    .filter(Boolean);
  const body = String(request.body ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    to,
    subject: String(request.subject ?? ""),
    preview: body.length > 280 ? body.slice(0, 280) + "…" : body,
  };
}

export async function handleInboxRequest(
  request: InboxRequest,
  directory: string,
  store?: SecretStore,
): Promise<unknown> {
  const inbox = new AgentInbox(directory, store ?? new OsKeychain({ directory }));
  const { action, inbox: address, ...input } = request.inbox;
  const which = address ? { inbox: address } : {};
  switch (action) {
    case "status":
      return { inboxes: (await inbox.list()).map(inboxStatus) };
    case "list":
      return { messages: await inbox.listMessages({ ...which, ...limitOf(input) }) };
    case "search":
      return { messages: await inbox.search({ ...which, ...searchOf(input) }) };
    case "read":
      return inbox.read({ ...which, id: String(input.id ?? "") });
    case "watch":
      return { messages: await inbox.watch({ ...which, key: String(input.key ?? "default") }) };
    case "draft":
      return inbox.draft({ ...which, ...sendOf(input) });
    case "send":
      return inbox.send({ ...which, ...sendOf(input) }, input.confirmed === true);
  }
}

function limitOf(input: InboxFields): { limit?: number } {
  return typeof input.limit === "number" ? { limit: input.limit } : {};
}

function searchOf(input: InboxFields): {
  query?: string;
  from?: string;
  limit?: number;
  days?: number;
} {
  return {
    ...(input.query ? { query: String(input.query) } : {}),
    ...(input.from ? { from: String(input.from) } : {}),
    ...limitOf(input),
    ...(typeof input.days === "number" ? { days: input.days } : {}),
  };
}

function sendOf(input: InboxFields): SendRequest {
  return {
    to: (Array.isArray(input.to) ? input.to : [input.to ?? ""]).map(String),
    subject: String(input.subject ?? ""),
    body: String(input.body ?? ""),
  };
}
