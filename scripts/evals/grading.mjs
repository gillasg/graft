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

/** The text each named artifact carries, for `contains`-style checks. */
export function artifactTexts(artifacts = {}) {
  const texts = {};
  const dom = artifacts.dom ?? artifacts;
  const domText =
    artifacts.domText ?? (isPlainObject(dom) ? (dom.text ?? dom.markdown ?? dom.html) : undefined);
  if (typeof domText === "string") texts.dom = domText;
  const shot = artifacts.screenshot;
  const shotText =
    (isPlainObject(shot) ? (shot.text ?? shot.ocr ?? shot.alt) : undefined) ??
    artifacts.screenshotText;
  if (typeof shotText === "string") texts.screenshot = shotText;
  const traceText = traceToText(artifacts.trace);
  if (traceText !== undefined) texts.trace = traceText;
  const resultText = textOf(artifacts.result ?? artifacts.fields);
  if (resultText !== undefined) texts.result = resultText;
  return texts;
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

function traceMatches(event, match = {}) {
  if (!isPlainObject(event)) return false;
  if (match.op !== undefined && event.op !== match.op) return false;
  if (
    match.method !== undefined &&
    String(event.method ?? "").toUpperCase() !== String(match.method).toUpperCase()
  )
    return false;
  if (match.status !== undefined && event.status !== match.status) return false;
  if (
    match.urlIncludes !== undefined &&
    !String(event.url ?? "").includes(String(match.urlIncludes))
  )
    return false;
  return true;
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

function gradeCheck(id, check, artifacts) {
  const texts = artifactTexts(artifacts);
  const source = check.source;
  const wanted = source ? [source] : Object.keys(texts);
  const present = wanted.filter((name) => texts[name] !== undefined);
  const missingSource = source !== undefined && present.length === 0;

  if (check.kind === "contains" || check.kind === "notContains" || check.kind === "matches") {
    if (missingSource) {
      return failure(id, check, `missing evidence source: ${source}`, { missingSource: source });
    }
    if (!present.length) {
      return failure(id, check, "no evidence text in artifacts", {
        missingSource: source ?? "any",
      });
    }
    let ok;
    let detail;
    if (check.kind === "matches") {
      const pattern = new RegExp(String(check.pattern ?? ""), "i");
      const hit = present.find((name) => pattern.test(texts[name]));
      ok = Boolean(hit);
      detail = ok
        ? `matched /${check.pattern}/ in ${hit}`
        : `no artifact matches /${check.pattern}/`;
    } else {
      const needle = String(check.text ?? "");
      const hit = present.find((name) => texts[name].toLowerCase().includes(needle.toLowerCase()));
      ok = check.kind === "contains" ? Boolean(hit) : !hit;
      detail = ok
        ? `${check.kind === "contains" ? "found" : "absent"}: ${JSON.stringify(needle)}`
        : `${check.kind === "contains" ? "missing" : "unexpectedly present"}: ${JSON.stringify(needle)}`;
    }
    return { id, ok, kind: check.kind, detail };
  }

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

  if (
    check.kind === "fieldEquals" ||
    check.kind === "fieldExists" ||
    check.kind === "fieldContains"
  ) {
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
    if (check.kind === "fieldEquals") {
      const ok = deepEqual(value, check.equals);
      return {
        id,
        ok,
        kind: check.kind,
        detail: `${check.path} ${ok ? "equals" : `is ${JSON.stringify(value)}, expected ${JSON.stringify(check.equals)}`}`,
      };
    }
    const haystack = typeof value === "string" ? value : JSON.stringify(value);
    const ok = haystack.toLowerCase().includes(String(check.text ?? "").toLowerCase());
    return {
      id,
      ok,
      kind: check.kind,
      detail: `${check.path} ${ok ? "contains" : "lacks"} ${JSON.stringify(check.text)}`,
    };
  }

  // traceHas / traceAbsent
  if (artifacts.trace === undefined) {
    return failure(id, check, "missing evidence source: trace", { missingSource: "trace" });
  }
  const found = traceEvents(artifacts.trace).some((event) => traceMatches(event, check.match));
  const ok = check.kind === "traceHas" ? found : !found;
  return {
    id,
    ok,
    kind: check.kind,
    detail: `${check.kind === "traceHas" ? (found ? "found" : "no") : found ? "unexpected" : "no"} trace event matching ${JSON.stringify(check.match ?? {})}`,
  };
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
export function classifyTriage({ evalCase, artifacts = {}, grades = [], history } = {}) {
  const malformed = caseMalformed(evalCase);
  if (malformed) return { cause: "case", reason: malformed };

  if (flipped(history, evalCase?.id)) {
    return { cause: "flake", reason: "same case flipped pass/fail across repeated runs" };
  }
  if (artifacts.flake === true) return { cause: "flake", reason: "artifacts.flake is set" };

  const failed = grades.filter((grade) => !grade.ok);
  const judgeFlag =
    artifacts.judgeError === true ||
    failed.some((grade) => grade.graderError) ||
    failed.some((grade) => grade.missingSource) ||
    (artifacts.judgeVerdict !== undefined &&
      Boolean(artifacts.judgeVerdict) !== grades.every((grade) => grade.ok));
  if (judgeFlag) {
    const why = failed.find((grade) => grade.graderError || grade.missingSource);
    return {
      cause: "judge",
      reason: why
        ? why.detail
        : "grader could not judge (missing evidence or judge verdict disagrees)",
    };
  }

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

/** Grade one case against its final artifacts. Never throws on malformed input. */
export function gradeCase(evalCase, artifacts = {}, options = {}) {
  const malformed = caseMalformed(evalCase);
  const grades = malformed
    ? []
    : (evalCase.requirements ?? []).map((req) => gradeRequirement(req, artifacts));
  const ok = !malformed && grades.length > 0 && grades.every((grade) => grade.ok);
  const triage = ok
    ? null
    : classifyTriage({ evalCase, artifacts, grades, history: options.history });
  return {
    id: evalCase?.id ?? null,
    caseId: evalCase?.id ?? null,
    ok,
    passed: grades.filter((grade) => grade.ok).length,
    failed: grades.filter((grade) => !grade.ok).length,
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
