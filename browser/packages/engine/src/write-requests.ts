// What a step sent that could change the site. Every request other than GET, HEAD or OPTIONS a tab
// made while a step ran is grouped by method + origin + path, with its answers, so the agent can
// tell whether a click really sent a write (or sent one it did not mean to). Analytics, beacons,
// bot sensors and challenge calls are counted in their own bucket: they write nothing the user
// cares about. Nothing here blocks a request; it is evidence only.

import { classifyRequest } from "./request-class.js";
import type { SoftBlock } from "./portal-challenge.js";

export type WriteInitiator = "ours" | "page" | "form";

export interface StateChangingRequest {
  method: string;
  origin: string;
  path: string;
  resourceType: string;
  count: number;
  /** Final statuses of the answered requests, in order. */
  statuses: number[];
  /** Requests still without an answer when the step ended. */
  unanswered: number;
  initiator: WriteInitiator;
}

export interface StateChangingSummary {
  requests: StateChangingRequest[];
  /** Groups left out past the cap. */
  omitted?: number;
  /** Telemetry, beacon, sensor and challenge writes, counted apart. */
  telemetry?: number;
}

/** The recorder's view of one request, as much as this summary needs. */
export interface ObservedRequest {
  url: string;
  method: string;
  type?: string;
  startedAt: number;
  status?: number;
  done?: boolean;
  failed?: string;
  aborted?: boolean;
  initiator?: { type?: string };
}

export type HostIncidentKind =
  | "observation_gap"
  | "capture_unavailable"
  | "dialog"
  | "waf_challenge"
  | "captcha_required"
  | "rate_limited"
  | "proxy_error";

export interface HostIncident {
  kind: HostIncidentKind;
  tabId?: number;
  detail?: string;
  /** The page may have sent a write the host could not see. */
  websiteEffect?: "may_have_dispatched";
}

/** The step note's name for a soft block, so a fetch that hit a wall names it the same way. */
export function hostIncidentOf(
  block: SoftBlock,
  options: { tabId?: number; host?: string } = {},
): HostIncident {
  const kind: HostIncidentKind =
    block.code === "WAF_CHALLENGE"
      ? "waf_challenge"
      : block.code === "CAPTCHA_REQUIRED"
        ? "captcha_required"
        : block.code === "RATE_LIMITED"
          ? "rate_limited"
          : "proxy_error";
  return {
    kind,
    ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
    detail: `${options.host ?? "the host"}: ${block.reason}`,
  };
}

export type WriteResponseClass = "confirmed" | "failed" | "queued" | "unknown";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const TELEMETRY = new Set(["tracker", "beacon", "sensor", "challenge"]);
const DEFAULT_CAP = 20;

export function isStateChangingMethod(method: string | undefined): boolean {
  return Boolean(method) && !READ_METHODS.has(String(method).toUpperCase());
}

function initiatorOf(request: ObservedRequest): WriteInitiator {
  if (request.type === "Document") return "form";
  // CDP marks requests no page script started (the host's own fetches) as "other".
  if (request.initiator?.type === "other") return "ours";
  return "page";
}

function isTelemetry(request: ObservedRequest): boolean {
  const facts = { url: request.url, method: request.method };
  return TELEMETRY.has(classifyRequest(request.type ? { ...facts, type: request.type } : facts));
}

function groupKey(request: ObservedRequest): { key: string; origin: string; path: string } {
  let origin = "";
  let path = request.url;
  try {
    const url = new URL(request.url);
    origin = url.origin;
    path = url.pathname;
  } catch {
    // An unparsable URL keeps its raw text as the path.
  }
  return { key: `${request.method.toUpperCase()} ${origin}${path}`, origin, path };
}

function addTo(group: StateChangingRequest, request: ObservedRequest): void {
  group.count += 1;
  if (typeof request.status === "number" && request.status > 0) group.statuses.push(request.status);
  else if (!request.done && !request.failed && !request.aborted) group.unanswered += 1;
}

/** Groups the state-changing requests seen since `since` (ms epoch). */
export function summarizeStateChanging(
  observed: Iterable<ObservedRequest>,
  options: { since: number; cap?: number },
): StateChangingSummary {
  const groups = new Map<string, StateChangingRequest>();
  let telemetry = 0;
  for (const request of observed) {
    if (request.startedAt < options.since || !isStateChangingMethod(request.method)) continue;
    if (isTelemetry(request)) {
      telemetry += 1;
      continue;
    }
    const { key, origin, path } = groupKey(request);
    let group = groups.get(key);
    if (!group) {
      group = {
        method: request.method.toUpperCase(),
        origin,
        path,
        resourceType: request.type ?? "Other",
        count: 0,
        statuses: [],
        unanswered: 0,
        initiator: initiatorOf(request),
      };
      groups.set(key, group);
    }
    addTo(group, request);
  }
  const cap = options.cap ?? DEFAULT_CAP;
  const all = [...groups.values()];
  return {
    requests: all.slice(0, cap),
    ...(all.length > cap ? { omitted: all.length - cap } : {}),
    ...(telemetry ? { telemetry } : {}),
  };
}

function hasErrorsArray(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const errors = (body as { errors?: unknown }).errors;
  return Array.isArray(errors) && errors.length > 0;
}

function parsedBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

function saysQueued(body: unknown): boolean {
  if (typeof body === "string") return /\b(queued|pending|accepted for processing)\b/i.test(body);
  if (!body || typeof body !== "object") return false;
  const status =
    (body as { status?: unknown; state?: unknown }).status ?? (body as { state?: unknown }).state;
  return typeof status === "string" && /^(queued|pending|processing)$/i.test(status);
}

function saysError(body: unknown): boolean {
  if (hasErrorsArray(body)) return true;
  if (body && typeof body === "object") {
    const record = body as { error?: unknown; success?: unknown; ok?: unknown };
    return Boolean(record.error) || record.success === false || record.ok === false;
  }
  return false;
}

/** What the site's answer to a write says happened. */
export function classifyWriteResponse(response: {
  status?: number;
  body?: unknown;
}): WriteResponseClass {
  const status = response.status;
  if (typeof status !== "number" || status <= 0) return "unknown";
  if (status >= 400) return "failed";
  const body = parsedBody(response.body);
  if (saysError(body)) return "failed";
  if (status === 202 || saysQueued(body)) return "queued";
  if (status >= 200 && status < 400) return "confirmed";
  return "unknown";
}

function short(group: StateChangingRequest): string {
  const answers = group.statuses.length ? ` [${group.statuses.join(",")}]` : "";
  const open = group.unanswered ? ` (${group.unanswered} unanswered)` : "";
  const times = group.count > 1 ? ` x${group.count}` : "";
  return `${group.method} ${group.origin}${group.path}${times}${answers}${open}`;
}

/** One compact note for a step result, or "" when the step sent no writes and nothing was missed. */
export function writeNote(summary: StateChangingSummary, incidents: HostIncident[] = []): string {
  const lines: string[] = [];
  if (summary.requests.length) {
    const more = summary.omitted ? `, +${summary.omitted} more` : "";
    lines.push(`stateChangingRequests: ${summary.requests.map(short).join("; ")}${more}`);
  }
  if (incidents.length) {
    const kinds = incidents.map((incident) =>
      incident.tabId === undefined ? incident.kind : `${incident.kind} (tab ${incident.tabId})`,
    );
    lines.push(
      `hostIncidents: ${kinds.join(", ")}. A write under an incident has an unknown outcome: read the site back before retrying.`,
    );
  }
  return lines.length ? `\n${lines.join("\n")}` : "";
}

/** The note for the tabs a step touched, read from their recorders. */
export function stepWriteNote(
  tabs: Iterable<number>,
  since: number,
  recorderOf: (tabId: number) => { entries: Map<string, ObservedRequest> } | undefined,
): string {
  const observed: ObservedRequest[] = [];
  const incidents: HostIncident[] = [];
  for (const tabId of tabs) {
    const recorder = recorderOf(tabId);
    if (!recorder) incidents.push({ kind: "capture_unavailable", tabId });
    else observed.push(...recorder.entries.values());
  }
  const summary = summarizeStateChanging(observed, { since });
  // A missing recorder only matters when the step may have written.
  return writeNote(summary, summary.requests.length ? incidents : []);
}
