// The structured answer a failed write-capable call gives its caller: did the change reach the
// site, and what may be done next. "may_have_applied" always tells the caller to read the site
// back before trying again, because a blind retry can place a second order.

export type WriteStatus = "not_attempted" | "may_have_applied" | "applied" | "not_applied";
export type RetryRule = "never" | "fix_input" | "repeat" | "re_read_first";

export interface WriteOutcome {
  writeStatus: WriteStatus;
  retryRule: RetryRule;
  message: string;
  /** The options the page really offers, when an input or choice was rejected. */
  available?: string[];
}

export interface WriteFailureFacts {
  error: string;
  /** State-changing requests the step sent (telemetry excluded). */
  sentWrites?: number;
  /** Final statuses of those requests. */
  statuses?: number[];
  /** Requests still unanswered when the step ended. */
  unanswered?: number;
  /** The step entered a commit mark before failing. */
  enteredCommit?: boolean;
  /** A host incident (observation gap, lost capture, dialog) during the step. */
  incident?: boolean;
  available?: string[];
}

export const VERIFY_FIRST =
  "The change may have reached the site: re-read the site to verify what happened before retrying.";

const NEVER =
  /\b(BLOCKED|blocked site|not allowed|permission denied|CAPTCHA|sign[- ]?in required)\b/i;
const INPUT =
  /\b(invalid|not one of|no option|unknown option|not found|no element|did not match|validation)\b/i;

function maybeApplied(facts: WriteFailureFacts): boolean {
  if (/CommitAlreadySent/.test(facts.error)) return true;
  if (facts.enteredCommit || facts.incident) return true;
  if (!facts.sentWrites) return false;
  if (facts.unanswered) return true;
  const statuses = facts.statuses ?? [];
  // Only plain client refusals (not 409 "already exists") prove the site kept nothing.
  return (
    !statuses.length || statuses.some((status) => status < 400 || status >= 500 || status === 409)
  );
}

function withAvailable(outcome: WriteOutcome, available: string[] | undefined): WriteOutcome {
  return available?.length ? { ...outcome, available: available.slice(0, 50) } : outcome;
}

/** Sorts a failure into write status and retry rule. */
export function writeFailureOutcome(facts: WriteFailureFacts): WriteOutcome {
  const reason = facts.error.split("\n")[0]?.slice(0, 300) ?? "";
  if (maybeApplied(facts))
    return withAvailable(
      {
        writeStatus: "may_have_applied",
        retryRule: "re_read_first",
        message: `${reason} ${VERIFY_FIRST}`,
      },
      facts.available,
    );
  if (facts.sentWrites)
    return withAvailable(
      {
        writeStatus: "not_applied",
        retryRule: "fix_input",
        message: `${reason} The site refused the change; fix the input before trying again.`,
      },
      facts.available,
    );
  if (NEVER.test(facts.error))
    return {
      writeStatus: "not_attempted",
      retryRule: "never",
      message: `${reason} Do not retry this call.`,
    };
  if (facts.available?.length || INPUT.test(facts.error))
    return withAvailable(
      {
        writeStatus: "not_attempted",
        retryRule: "fix_input",
        message: `${reason} Nothing was sent; fix the input${facts.available?.length ? " using one of the available options" : ""}.`,
      },
      facts.available,
    );
  return {
    writeStatus: "not_attempted",
    retryRule: "repeat",
    message: `${reason} Nothing was sent; it is safe to repeat.`,
  };
}

/** Reads the write note a step result carries (write-requests.ts writeNote) back into facts. */
export function writeFactsFromOutput(output: string, error: string): WriteFailureFacts {
  const line = /^stateChangingRequests: (.*)$/m.exec(output)?.[1] ?? "";
  const groups = line ? line.split("; ") : [];
  const statuses = [...line.matchAll(/\[([\d,]+)\]/g)].flatMap((match) =>
    (match[1] ?? "").split(",").map(Number),
  );
  const unanswered = [...line.matchAll(/\((\d+) unanswered\)/g)].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  );
  return {
    error,
    sentWrites: groups.length,
    statuses,
    unanswered,
    incident: /^hostIncidents: /m.test(output),
  };
}
