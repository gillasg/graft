// Did a write really take effect? A 200 is not proof: many sites answer "OK" with an error body,
// accept the request and quietly ignore it, or reject it inside a 200 envelope. This verifier reads
// the signals a write already produced, with no extra model call, and says done, not_done or
// unknown. "unknown" means the caller must read the site back before assuming the change.
//
// Order matters: a configured read-after-write check wins, then an HTTP refusal that proves the
// site kept nothing, then an explicit error or success in the body, then a page or URL change.
// A silent 2xx with no marker is unknown, never done.

export type WriteVerdict = "done" | "not_done" | "unknown";

export interface WriteVerification {
  /** HTTP status of the write request, when the way sent one. */
  status?: number;
  /** The parsed response body, or the way's result when it sent no request. */
  body?: unknown;
  /** A configured read-after-write check on the same site. */
  readBack?: { ok: boolean; missing?: string[] };
  /** The page's URL before and after a page or steps write. */
  urlBefore?: string;
  urlAfter?: string;
}

export interface WriteOutcomeVerdict {
  /** True when the change is visible on the site. */
  status: WriteVerdict;
  /** One plain line saying which signal decided it. */
  reason: string;
  /** The smallest piece of evidence: a status class, a body flag or a URL. */
  evidence?: string;
}

/** Statuses a page or an API can answer and still leave nothing behind. */
const REFUSED = new Set([400, 401, 403, 404, 405, 409, 410, 412, 413, 415, 422, 429]);
const SUCCESS_WORDS = /^(ok|success|succeeded|created|done|saved|accepted)$/i;
const ERROR_WORDS = /^(error|failed|failure|invalid|rejected)$/i;

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function flag(
  value: unknown,
  names: readonly string[],
): { name: string; value: unknown } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  for (const name of names) if (Object.hasOwn(record, name)) return { name, value: record[name] };
  return undefined;
}

function hasEntries(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

/** A body that says the site refused or ignored the write. */
function refusal(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  return (
    errorFieldRefusal(body) ??
    falseFlagRefusal(record) ??
    errorsRefusal(body) ??
    statusWordRefusal(record)
  );
}

function errorFieldRefusal(body: unknown): string | undefined {
  const error = flag(body, ["error", "errorMessage", "error_message"]);
  if (!error || !hasEntries(error.value)) return undefined;
  return `the response carries ${error.name}: ${textOf(error.value) ?? "an error"}`.slice(0, 160);
}

function falseFlagRefusal(record: Record<string, unknown>): string | undefined {
  if (record.ok === false || record.success === false) {
    const message = textOf(record.message) ?? textOf(record.reason);
    return message
      ? `the response says ok: false: ${message}`.slice(0, 160)
      : "the response says ok: false";
  }
  if (record.created === false || record.saved === false) return "the response says created: false";
  return undefined;
}

function errorsRefusal(body: unknown): string | undefined {
  const errors = flag(body, ["errors"]);
  if (!errors || !hasEntries(errors.value)) return undefined;
  const first = Array.isArray(errors.value) ? errors.value[0] : errors.value;
  const message =
    first && typeof first === "object"
      ? textOf((first as Record<string, unknown>).message)
      : textOf(first);
  return message
    ? `the response carries errors: ${message}`.slice(0, 160)
    : "the response carries errors";
}

function statusWordRefusal(record: Record<string, unknown>): string | undefined {
  const status = textOf(record.status);
  return status && ERROR_WORDS.test(status) ? `the response says status: ${status}` : undefined;
}

/** A body that says the write landed. */
function confirmation(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  if (record.ok === true || record.success === true) return "the response says ok: true";
  if (record.created === true || record.saved === true) return "the response says created: true";
  const status = textOf(record.status);
  if (status && SUCCESS_WORDS.test(status)) return `the response says status: ${status}`;
  const id = flag(body, ["id", "insertedId", "recordId", "record_id"]);
  if (id && textOf(id.value)) return `the response carries ${id.name}: ${textOf(id.value)}`;
  return undefined;
}

function readBackVerdict(readBack: { ok: boolean; missing?: string[] }): WriteOutcomeVerdict {
  if (readBack.ok)
    return {
      status: "done",
      reason: "the site shows the change when read back",
      evidence: "read_back: present",
    };
  const missing = readBack.missing?.slice(0, 5).join(", ");
  return {
    status: "not_done",
    reason: missing
      ? `the read-back did not find: ${missing}`
      : "the read-back did not find the change",
    evidence: "read_back: missing",
  };
}

function statusVerdict(status: number): WriteOutcomeVerdict | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (REFUSED.has(status) || (status >= 400 && status < 500))
    return {
      status: "not_done",
      reason: `the site refused the write with HTTP ${status}`,
      evidence: `status: ${status}`,
    };
  if (status >= 500)
    return {
      status: "unknown",
      reason: `the site answered HTTP ${status}; the write may have landed before the error`,
      evidence: `status: ${status}`,
    };
  return {
    status: "unknown",
    reason: `the site answered HTTP ${status}, which settles nothing`,
    evidence: `status: ${status}`,
  };
}

/**
 * Sorts the signals a write produced into done, not_done or unknown. Deterministic: the same
 * signals always give the same verdict.
 */
export function verifyWrite(signals: WriteVerification): WriteOutcomeVerdict {
  if (signals.readBack) return readBackVerdict(signals.readBack);
  if (signals.status !== undefined) {
    const byStatus = statusVerdict(signals.status);
    if (byStatus) return byStatus;
  }
  const refused = refusal(signals.body);
  if (refused) return { status: "not_done", reason: refused, evidence: "body: refusal marker" };
  const confirmed = confirmation(signals.body);
  if (confirmed)
    return { status: "done", reason: confirmed, evidence: "body: confirmation marker" };
  if (signals.urlBefore && signals.urlAfter && signals.urlBefore !== signals.urlAfter)
    return {
      status: "done",
      reason: "the page moved after the write",
      evidence: `url: ${signals.urlAfter}`.slice(0, 200),
    };
  return {
    status: "unknown",
    reason:
      "the site accepted the write with no confirmation; read the site back before assuming it landed",
    evidence: signals.status !== undefined ? `status: ${signals.status}` : "no confirming signal",
  };
}
