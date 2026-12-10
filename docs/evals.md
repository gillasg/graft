# How Graft is measured

Graft is checked against a private eval suite before each release. This page reports the latest run as it came out, including what failed.

## How grading works

- **Tasks run on local copies of real sites** (shops, inboxes, forms, ticket pages), served from a fixture server. The same task gives the same page every time.
- **Graded on the outcome, not on what the agent says.** Each task has a check script that reads the fixture's own log or the final page: whether the order was placed, whether the field holds the right value, when the watcher first asked for the page. If the agent claims success without the state to match, the task fails.
- **Harness errors are counted separately.** If the fixture server goes down or the grader crashes, the task is rerun once and then left out of the pass rate, so those failures aren't blamed on the agent.
- **Every run records cost and time** at the model's list price, from the provider's token counts.
- **The bot-detector suite runs on a home connection** against the public detector pages, and is decided from what each page showed.

## Per-requirement grading and triage

Whole-task pass/fail hides partial progress, so each case can also declare requirements (`scripts/evals/grading.mjs`). Each requirement is graded independently against the final artifacts only — final DOM text/markdown, screenshot text/OCR, the trace (events by op/method/URL/status), and the run result (dotted field paths) — never against what the agent claimed:

- `contains` / `notContains` / `matches` over an artifact text source (`dom` | `screenshot` | `trace` | `result`)
- `urlIncludes` on the final URL; `fieldEquals` / `fieldExists` / `fieldContains` on the result
- `traceHas` / `traceAbsent` for a matching trace event

A case passes only when every requirement passes, so the legacy whole-task fields (`ok`, `total`, `passed`, `failed`, `passRate`) keep their meaning; the report adds per-requirement results, a `requirementPassRate`, and triage counts. Every failing case gets exactly one triage cause, by these rules in order:

1. **case** — the case is malformed (no requirements, duplicate ids, unknown check kind)
2. **flake** — the same case flipped pass/fail across repeated runs, is flagged flaky, or the trace shows only a transient transport/timeout failure
3. **judge** — grading could not judge: a required evidence source is missing from the artifacts, the grader errored, or a judge verdict contradicts the deterministic grade
4. **site** — the site blocked the work: bot/sign-in wall in the final DOM, HTTP 403/429/503 in the trace, or an explicit site-blocked flag
5. **playbook** — none of the above: the requirement genuinely was not met in the final state, so the ability/playbook path is what to fix

## Latest results: Grok 4.7, thinking high, 21 Nov 2026

### Lane A: 23 everyday tasks

**18/23 passed (78%, 95% CI 58–90%).** Cost $0.93 at list price for all 23. Wall time 39 min, running 2 at a time.

Failures:

| Task | What happened |
| --- | --- |
| i8: grab tickets when they open | It created a watcher, but then waited inside the chat and deleted the watcher. The task needs the first request within 3 s of the sale opening. |
| i6: buy as soon as a drop opens | It waited inside the chat instead of creating a watcher. |
| i2: tell me when the price drops | It created a 5-minute watcher, but the price flipped before the first check. |
| Two tasks over budget | They finished correctly but went over their step or minute budget, so they count as not passed. |

All three real failures come from one cause. For timing-critical watches, the agent doesn't yet pick a fast, model-free watcher on its own. That's the next fix. The same three tasks fail on DeepSeek V4.1 Flash too, so the cause is in Graft's guidance, not the model.

### Bot detectors

| Detector | Result |
| --- | --- |
| BrowserScan | pass |
| CreepJS | pass |
| Cloudflare | pass |
| DataDome | pass |
| HUMAN (PerimeterX) | pass |
| Fingerprint (bot detection) | pass |
| Sannysoft | fail: WebGL vendor and renderer, because the test server has no GPU |
| Pixelscan | undecided: the page reports the proxy the test uses |

### First-tool choice

115 situations × 3 repeats. Each one checks whether the agent's first tool call is the right kind: for example, a routine for "tell me when", an ability for a saved task, a crawl for a whole site.

**43% right on the first call, 49% within 3 steps.** On DeepSeek V4.1 Flash the same suite scores 35% and 39%. The weakest area is watchers (0 of 14 on both models): the agent reads the page before creating the routine. That's the same gap Lane A shows.

## Offline RRSI Ability optimization (`harness-opt`)

`scripts/evals/harness-opt.mjs` is the selection loop for letting an offline agent optimize one site's Ability. It runs main and candidate suites alternately (main first, so drift hits both) for up to 6 runs each, then applies non-compensatory gates — a candidate is accepted only if **all** pass, and a high score never compensates for a failed gate:

1. **Anti-overfitting** — added lines of the candidate diff may not contain literals copied from the case files (queries, addresses, expected values, selectors, item names) or a hardcoded search URL. Rejected before any score counts.
2. **Noise (RRSI δ)** — δ is 2× the sample stddev of the repeated main-suite scores (the score is caller-owned: pass a speed-aware metric for a speed campaign, otherwise requirement pass rate). The candidate's mean score must beat main's mean by strictly more than δ.
3. **Zero regression** — candidate mean pass rate must be at least main's. A faster-but-flakier candidate is rejected here even if its score rose.
4. **Held-out siblings** — every held-out case must pass in every candidate run, and at least one held-out case must exist; missing coverage fails closed.

On accept, at most 2 lessons (site or global scope) are written; rejected campaigns write none. `node scripts/evals/harness-opt.mjs --dry-run` runs the fixture campaign end to end with no live sites, which is also how the tests drive it — live optimization never runs in CI.

## Hill-climb log

Each change to Graft's guidance or tools is measured against the suite before it is kept.

| Date | Change | Measured on | Before | After | Kept? |
| --- | --- | --- | --- | --- | --- |
| 21 Nov 2026 | Watchers: create the routine within two steps and end the turn; set the interval from how fast the condition changes | First-tool choice, 14 watcher situations ×3, Grok 4.7 | 0/14 within 3 steps | 5/14 within 3 steps (still 0/14 on the first call) | Yes; first-call gap still open |

## Earlier runs (DeepSeek V4.1 Flash, thinking high)

| Date | Lane A | First-tool choice |
| --- | --- | --- |
| 19 Nov 2026 | 15–16/23 | 35% |
| 18 Nov 2026 | 17/23 | not run |
