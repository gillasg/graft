// Per-requirement final-state grading for eval cases, plus single-cause triage.
//
// Additive to the legacy whole-task report shape ({ok,total,passed,failed,passRate}):
// gradeRun keeps those fields with the same meaning (a case passes only when every
// requirement passes) and adds per-requirement results and one triage cause per
// failing case. Grading reads only final artifacts (final DOM, screenshot text/OCR,
// trace, and the run result), never what the agent claimed.
//
// Requirement checks (case.requirements[i].check):
//   {kind:"contains", text, source?}      source text includes text (case-insensitive)
//   {kind:"notContains", text, source?}   source text excludes text
//   {kind:"matches", pattern, source?}    source text matches the RegExp source `pattern`
//   {kind:"urlIncludes", text}            final URL includes text
//   {kind:"fieldEquals", path, equals}    dotted path in result/fields deep-equals `equals`
//   {kind:"fieldExists", path}            dotted path exists and is not null/undefined
//   {kind:"fieldContains", path, text}    string/JSON at path contains text
//   {kind:"traceHas", match}              a trace event matches match {op,urlIncludes,method,status}
//   {kind:"traceAbsent", match}           no trace event matches
// source: "dom" | "screenshot" | "trace" | "result" (default: any text source that exists).
//
// Triage: exactly one cause per failing case (null when passing). Rules, in order:
//   1. case      — the case itself is malformed: no requirements, duplicate requirement
//                  ids, or an unknown check kind. Nothing downstream can be trusted.
//   2. flake     — the same case flipped pass/fail across repeated runs
//                  (options.history), artifacts.flake is set, or the trace shows a
//                  transient transport/timeout failure with no site-block signal.
//   3. judge     — grading could not judge: a failed requirement's evidence source is
//                  missing from the artifacts, the grader threw, or an explicit
//                  artifacts.judgeVerdict contradicts the deterministic grade.
//   4. site      — the site blocked the work: bot/captcha/sign-in wall text in the final
//                  DOM, a 403/429/503 in the trace, an explicit siteBlocked flag, or
//                  artifacts.blockers naming the site.
//   5. playbook  — everything above is ruled out, so the requirement genuinely was not
//                  met in the final state: the ability/playbook path taken did not
//                  achieve it (artifacts.playbookError strengthens this, it is not
//                  required). This is the default for a real unmet requirement.

export const TRIAGE_CAUSES = ["judge", "case", "playbook", "site", "flake"];

const CHECK_KINDS = new Set([
  "contains",
  "notContains",
  "matches",
  "urlIncludes",
  "fieldEquals",
  "fieldExists",
  "fieldContains",
  "traceHas",
  "traceAbsent",
]);

const SITE_BLOCK_TEXT =
  /bot-check|captcha|are you a robot|access denied|verify you are human|sign in to continue|log in to continue|just a moment/i;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function dig(object, path) {
  let current = object;
  for (const part of String(path ?? "").split(".")) {
    if (!part || current === null || typeof current !== "object" || !(part in current)) {
      return { found: false, value: undefined };
    }
    current = current[part];
  }
  return { found: current !== undefined && current !== null, value: current };
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return aKeys.length === bKeys.length && aKeys.every((key) => deepEqual(a[key], b[key]));
}

function textOf(value) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function domTextOf(artifacts) {
  const dom = artifacts.dom ?? artifacts;
  const text =
    artifacts.domText ?? (isPlainObject(dom) ? (dom.text ?? dom.markdown ?? dom.html) : undefined);
  return typeof text === "string" ? text : undefined;
}

function screenshotTextOf(artifacts) {
  const shot = artifacts.screenshot;
  const text =
    (isPlainObject(shot) ? (shot.text ?? shot.ocr ?? shot.alt) : undefined) ??
    artifacts.screenshotText;
  return typeof text === "string" ? text : undefined;
}

/** The text each named artifact carries, for `contains`-style checks. */
export function artifactTexts(artifacts = {}) {
  const candidates = {
    dom: domTextOf(artifacts),
    screenshot: screenshotTextOf(artifacts),
    trace: traceToText(artifacts.trace),
    result: textOf(artifacts.result ?? artifacts.fields),
  };
  return Object.fromEntries(Object.entries(candidates).filter(([, text]) => text !== undefined));
}

function traceEvents(trace) {
  if (Array.isArray(trace)) return trace;
  if (isPlainObject(trace) && Array.isArray(trace.events)) return trace.events;
  return [];
}

function traceToText(trace) {
  const events = traceEvents(trace);
  if (!events.length && !isPlainObject(trace)) return undefined;
  return events
    .map((event) =>
      [event.op, event.method, event.url, event.status, event.error]
        .filter((part) => part !== undefined && part !== null && part !== "")
        .join(" "),
    )
    .join("\n");
}

const TRACE_CHECKS = [
  ["op", (event, want) => event.op === want],
  [
    "method",
    (event, want) => String(event.method ?? "").toUpperCase() === String(want).toUpperCase(),
  ],
  ["status", (event, want) => event.status === want],
  ["urlIncludes", (event, want) => String(event.url ?? "").includes(String(want))],
];

function traceMatches(event, match = {}) {
  if (!isPlainObject(event)) return false;
  return TRACE_CHECKS.every(([key, check]) => match[key] === undefined || check(event, match[key]));
}

function failure(id, check, detail, extra = {}) {
  return { id, ok: false, kind: check?.kind ?? null, detail, ...extra };
}

/** Grade one requirement against the final artifacts. Never throws. */
export function gradeRequirement(requirement, artifacts = {}) {
  const id = requirement?.id ?? null;
  const check = requirement?.check;
  if (!check || !CHECK_KINDS.has(check.kind)) {
    return failure(id, check, `unknown check kind: ${String(check?.kind)}`, { malformed: true });
  }
  try {
    return gradeCheck(id, check, artifacts);
  } catch (error) {
    return failure(
      id,
      check,
      `grader error: ${error instanceof Error ? error.message : String(error)}`,
      {
        graderError: true,
      },
    );
  }
}

function gradeTextCheck(id, check, artifacts) {
  const texts = artifactTexts(artifacts);
  const source = check.source;
  const wanted = source ? [source] : Object.keys(texts);
  const present = wanted.filter((name) => texts[name] !== undefined);
  if (source !== undefined && present.length === 0) {
    return failure(id, check, `missing evidence source: ${source}`, { missingSource: source });
  }
  if (present.length === 0) {
    return failure(id, check, "no evidence text in artifacts", {
      missingSource: source ?? "any",
    });
  }
  if (check.kind === "matches") return gradeMatchesCheck(id, check, texts, present);
  return gradeContainsCheck(id, check, texts, present);
}

function gradeMatchesCheck(id, check, texts, present) {
  const pattern = new RegExp(String(check.pattern ?? ""), "i");
  const hit = present.find((name) => pattern.test(texts[name]));
  return {
    id,
    ok: Boolean(hit),
    kind: check.kind,
    detail: hit ? `matched /${check.pattern}/ in ${hit}` : `no artifact matches /${check.pattern}/`,
  };
}

function gradeContainsCheck(id, check, texts, present) {
  const needle = String(check.text ?? "");
  const hit = present.find((name) => texts[name].toLowerCase().includes(needle.toLowerCase()));
  const wants = check.kind === "contains";
  const ok = wants ? Boolean(hit) : !hit;
  const word = ok ? (wants ? "found" : "absent") : wants ? "missing" : "unexpectedly present";
  return { id, ok, kind: check.kind, detail: `${word}: ${JSON.stringify(needle)}` };
}

function gradeFieldCheck(id, check, artifacts) {
  const root = artifacts.result ?? artifacts.fields ?? artifacts.dom?.data ?? {};
  const { found, value } = dig(root, check.path);
  if (check.kind === "fieldExists") {
    return {
      id,
      ok: found,
      kind: check.kind,
      detail: found ? `${check.path} present` : `${check.path} missing`,
    };
  }
  if (!found) return { id, ok: false, kind: check.kind, detail: `${check.path} missing` };
  if (check.kind === "fieldEquals") return gradeEqualsCheck(id, check, value);
  return gradeFieldContainsCheck(id, check, value);
}

function gradeEqualsCheck(id, check, value) {
  const ok = deepEqual(value, check.equals);
  const detail = ok
    ? `${check.path} equals expected`
    : `${check.path} is ${JSON.stringify(value)}, expected ${JSON.stringify(check.equals)}`;
  return { id, ok, kind: check.kind, detail };
}

function gradeFieldContainsCheck(id, check, value) {
  const haystack = typeof value === "string" ? value : JSON.stringify(value);
  const ok = haystack.toLowerCase().includes(String(check.text ?? "").toLowerCase());
  return {
    id,
    ok,
    kind: check.kind,
    detail: `${check.path} ${ok ? "contains" : "lacks"} ${JSON.stringify(check.text)}`,
  };
}

function gradeTraceCheck(id, check, artifacts) {
  if (artifacts.trace === undefined) {
    return failure(id, check, "missing evidence source: trace", { missingSource: "trace" });
  }
  const found = traceEvents(artifacts.trace).some((event) => traceMatches(event, check.match));
  const wants = check.kind === "traceHas";
  const ok = wants ? found : !found;
  const word = wants ? (found ? "found" : "no") : found ? "unexpected" : "no";
  return {
    id,
    ok,
    kind: check.kind,
    detail: `${word} trace event matching ${JSON.stringify(check.match ?? {})}`,
  };
}

const TEXT_KINDS = new Set(["contains", "notContains", "matches"]);
const FIELD_KINDS = new Set(["fieldEquals", "fieldExists", "fieldContains"]);

function gradeCheck(id, check, artifacts) {
  if (TEXT_KINDS.has(check.kind)) return gradeTextCheck(id, check, artifacts);
  if (FIELD_KINDS.has(check.kind)) return gradeFieldCheck(id, check, artifacts);
  if (check.kind === "urlIncludes") {
    const url = artifacts.url ?? artifacts.dom?.url ?? "";
    const ok = String(url).includes(String(check.text ?? ""));
    return {
      id,
      ok,
      kind: check.kind,
      detail: ok ? `url includes ${check.text}` : `url is ${url || "(none)"}`,
    };
  }
  return gradeTraceCheck(id, check, artifacts);
}

function caseMalformed(evalCase) {
  if (!Array.isArray(evalCase?.requirements) || evalCase.requirements.length === 0) {
    return "case has no requirements";
  }
  const ids = evalCase.requirements.map((req) => req?.id);
  if (ids.some((id) => !id)) return "a requirement has no id";
  if (new Set(ids).size !== ids.length) return "duplicate requirement ids";
  const bad = evalCase.requirements.find((req) => !CHECK_KINDS.has(req?.check?.kind));
  if (bad) return `requirement ${bad.id} has unknown check kind: ${String(bad.check?.kind)}`;
  return null;
}

function flipped(history, caseId) {
  const outcomes = (history ?? [])
    .filter((entry) => entry?.caseId === caseId)
    .map((entry) => entry.ok);
  return outcomes.some(Boolean) && outcomes.some((ok) => !ok);
}

function transientTrace(trace) {
  return traceEvents(trace).some(
    (event) =>
      event.transient === true ||
      /timeout|timed out|net::ERR_|ECONNRESET|ETIMEDOUT|network error/i.test(
        String(event.error ?? ""),
      ),
  );
}

function siteBlocked(artifacts) {
  if (artifacts?.siteBlocked === true) return "artifacts.siteBlocked";
  if (Array.isArray(artifacts?.blockers) && artifacts.blockers.length) {
    return `blockers: ${artifacts.blockers.join(", ")}`;
  }
  const wall = SITE_BLOCK_TEXT.test(artifactTexts(artifacts).dom ?? "");
  if (wall) return "final DOM shows a bot/sign-in wall";
  const blocked = traceEvents(artifacts?.trace).find((event) =>
    [403, 429, 503].includes(event.status),
  );
  if (blocked) return `trace shows HTTP ${blocked.status} from ${blocked.url ?? "(unknown)"}`;
  return null;
}

/**
 * The single triage cause for a graded case, or null when it passed.
 * grades/artifacts/history are the inputs gradeCase already has; exported for
 * runners that grade requirements themselves.
 */
function flakeReason({ evalCase, artifacts, history }) {
  if (flipped(history, evalCase?.id)) return "same case flipped pass/fail across repeated runs";
  if (artifacts.flake === true) return "artifacts.flake is set";
  return null;
}

function judgeReason(artifacts, grades) {
  const failed = grades.filter((grade) => !grade.ok);
  const why = failed.find((grade) => grade.graderError || grade.missingSource);
  const verdictClash =
    artifacts.judgeVerdict !== undefined &&
    Boolean(artifacts.judgeVerdict) !== grades.every((grade) => grade.ok);
  if (artifacts.judgeError === true || why || verdictClash) {
    return why
      ? why.detail
      : "grader could not judge (missing evidence or judge verdict disagrees)";
  }
  return null;
}

export function classifyTriage({ evalCase, artifacts = {}, grades = [], history } = {}) {
  const malformed = caseMalformed(evalCase);
  if (malformed) return { cause: "case", reason: malformed };
  const flake = flakeReason({ evalCase, artifacts, history });
  if (flake) return { cause: "flake", reason: flake };
  const judge = judgeReason(artifacts, grades);
  if (judge) return { cause: "judge", reason: judge };
  if (transientTrace(artifacts.trace) && !siteBlocked(artifacts)) {
    return { cause: "flake", reason: "trace shows a transient transport/timeout failure" };
  }
  const blocked = siteBlocked(artifacts);
  if (blocked) return { cause: "site", reason: blocked };
  return {
    cause: "playbook",
    reason: artifacts.playbookError
      ? `playbook/ability path failed: ${String(artifacts.playbookError)}`
      : "requirement not met in the final state (playbook/ability path did not achieve it)",
  };
}

function gradeCounts(grades) {
  return grades.reduce(
    (counts, grade) =>
      grade.ok
        ? { ...counts, passed: counts.passed + 1 }
        : { ...counts, failed: counts.failed + 1 },
    { passed: 0, failed: 0 },
  );
}

function gradesForCase(evalCase, artifacts, malformed) {
  return malformed ? [] : evalCase.requirements.map((req) => gradeRequirement(req, artifacts));
}

function casePassed(grades, malformed) {
  return !malformed && grades.length > 0 && grades.every((grade) => grade.ok);
}

/** Grade one case against its final artifacts. Never throws on malformed input. */
export function gradeCase(evalCase, artifacts = {}, options = {}) {
  const malformed = caseMalformed(evalCase);
  const grades = gradesForCase(evalCase, artifacts, malformed);
  const ok = casePassed(grades, malformed);
  const triage = ok
    ? null
    : classifyTriage({ evalCase, artifacts, grades, history: options.history });
  const caseId = evalCase?.id ?? null;
  return {
    id: caseId,
    caseId,
    ok,
    ...gradeCounts(grades),
    requirements: grades,
    triage: triage?.cause ?? null,
    triageReason: triage?.reason ?? null,
  };
}

/**
 * Grade a whole run. `entries` is [{case|cases..., artifacts}] or
 * [{evalCase, artifacts}]. Keeps the legacy whole-task fields and adds
 * per-requirement detail plus triage counts.
 */
export function gradeRun(entries = [], options = {}) {
  const cases = (entries ?? []).map((entry) =>
    gradeCase(entry.evalCase ?? entry.case ?? entry, entry.artifacts ?? {}, options),
  );
  const passed = cases.filter((entry) => entry.ok).length;
  const triageCounts = Object.fromEntries(TRIAGE_CAUSES.map((cause) => [cause, 0]));
  for (const entry of cases) if (entry.triage) triageCounts[entry.triage] += 1;
  const requirementTotal = cases.reduce((sum, entry) => sum + entry.requirements.length, 0);
  const requirementPassed = cases.reduce((sum, entry) => sum + entry.passed, 0);
  return {
    ok: passed === cases.length,
    total: cases.length,
    passed,
    failed: cases.length - passed,
    passRate: cases.length === 0 ? 1 : Number((passed / cases.length).toFixed(4)),
    requirements: { total: requirementTotal, passed: requirementPassed },
    requirementPassRate:
      requirementTotal === 0 ? 1 : Number((requirementPassed / requirementTotal).toFixed(4)),
    triageCounts,
    cases,
  };
}
