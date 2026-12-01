// The autonomous QA pilot's brief. It is executed by OpenCode (not by Graft's own model), so the
// tester is independent of the product it audits and every Retina PNG is inspected by a vision
// model. OpenCode Go credits pay for this; Graft's Gemini spend stays metered on its own.

import { REAL_SITES } from "./real-sites.mjs";

export const QA_RESULT_MARKER = "QA_RESULT_JSON:";

const GROUND_RULES = `Ground rules, all mandatory:
- You are auditing a live install. The \`graft\` CLI is on PATH, the daemon is running, and the same Chrome profile holds the extension. \`graft --help\` lists every command; run it before guessing a flag.
- Never sign up, sign in, pay, post, book, message anyone, or change an account. Never print a secret, token, cookie or password. Never read or write files outside the artifacts directory and the OS temp directory.
- Only open tabs you need. Close every tab you open, delete every automation, boost and MCP token you create, and finish with no leftover tabs or bookmarks.
- Do not touch GitHub, do not run \`gh\`, do not start tunnels (no bore, tmate, ngrok, sshd) and do not use background jobs or sleeps to wait.
- Every finding needs evidence: the exact command or browser cell you ran and a one-line quote of its result. A finding without evidence is invalid.
- If a step is impossible on this machine (for example a screen-capture device is missing), say so plainly under that check instead of marking it passed.`;

const ADVERSARIAL = `Adversarial torture pass. You are trying to break Graft, not to confirm it works. Pass 1: break it. Pass 2: break it again after it recovers. Every attempt gets a verdict.
- Rapid Stop -> immediate follow-up: start a long task, press Stop within two seconds, then send "Reply with ONLY: RECOVERED" at once. The box must not wedge, lose the transcript, or refuse the next run.
- Esc, outside click and pill reopen: tuck with Esc, reopen with the pill, tuck with a real click outside the box, reopen again, and repeat while an answer is streaming.
- Tab switching mid-run: with a run going, switch between three real big-site tabs (Hacker News, Wikipedia, GitHub), then come back. The transcript, Stop button and working bar must stay correct.
- Drafts across tuck and reopen: type a unique marker, tuck, reopen, prove the marker survived, add a second marker, tuck and reopen again. Try the same after a Stop.
- Heavy SPA Boosts: save a boost that changes body styling on news.ycombinator.com, en.wikipedia.org/wiki/Apollo_11, github.com/trending and www.amazon.com; reload each and confirm it applies, then delete every boost.
- Wide production tables: ask for a wide table as Markdown on Wikipedia, IMDb, OpenLibrary or PyPI; judge every column, wrapping and horizontal scroll.
- $0 Rung-0 replays: replay the fresh site's mapped operation through \`graft call <site> <op> ... --transport page\`, confirm zero model calls and no leaked tab, twice in a row.
- Real \`graft record\`: record a short take on a real page, stop it, and confirm a non-empty MP4 with its raw frames deleted.
- Live MCP under real calls: exercise \`graft mcp\` over stdio and Streamable HTTP with initialize, tools/list and a tools/call against the mapped site; confirm the 401 before the token and after revoke.
- Double submit, Stop then Esc in the same second, and reopening the side panel mid-run. Anything that stalls past a few seconds is a P0 or P1, not a flake.`;

function realSiteLines() {
  return REAL_SITES.map((site) => `- ${site.url}`).join("\n");
}

const VISION_RULES = `Visual inspection is your main job:
- Start with the contact sheet screenshots/mac-soak-grid.png, then open every individual PNG at full resolution. Do not skip any and do not infer from filenames.
- For each, judge macOS font rendering (weight, hinting, blur), spacing rhythm, text clipping or ellipsis, control alignment, table column fit, contrast, and dark-mode polish (edges, shadows, borders, dim overlays).
- The cursor box is a single morphing surface: compose, live transcript, working bar, answer, hand-off card. Judge each state for clipping, jump, wrong corner growth, and whether the tucked bar sits where it should.
- Compare states against each other: text that shifts by a pixel between compose and answer, a pill that overlaps content, a table that wraps mid-word, or a label that changes size is a finding.
- Capture a fresh Retina PNG of every glitch you find and inspect it too. Report with zero sugarcoating: name the pixel-level defect, the state, and the screenshot.`;

const SEVERITY = `Severity, decided by what a user feels:
- P0 blocks the product: a stuck cursor box, a run that never answers, data loss, a security or secret leak, a crash, or a step that cannot be recovered without restarting Chrome.
- P1 breaks a capability: a feature that fails reproducibly but has a workaround, a visual defect that hides text or a control, a hand-off that does not surface, or a $-cost surprise.
- P2 is polish: spacing, alignment, copy, a one-off glitch, an unclear message, or a slow-but-working path.`;

const OUTPUT = `Return exactly one final message: the marker ${QA_RESULT_MARKER} followed by one JSON object on a single line (no prose before it in that message, no trailing text). Shape:
{"overallPass": boolean, "summary": string, "checks": [{"id": string, "capability": string, "status": "pass"|"fail"|"blocked", "evidence": string}], "findings": [{"level": "P0"|"P1"|"P2", "area": string, "finding": string, "evidence": string, "followUp": string}], "visionFindings": [{"screenshot": string, "finding": string, "level": "P0"|"P1"|"P2"}], "strengths": string[], "recommendedFollowUp": string|null}
overallPass is true only when no P0 or P1 finding exists and every matrix check that could run passed.`;

const MATRIX = `Capability matrix to verify, in this order:
1. Install, daemon and stutter: \`graft doctor --json\` (every required check ok), \`graft status --json\`, \`graft browsers --json\`, the launchd service (\`launchctl print gui/$(id -u)/com.graft.daemon\`), the native messaging manifest, and the daemon log's event-loop block count and worst block (\`~/Library/Application Support/Graft/daemon-launchd.log\`).
2. Cursor box and side panel: summon with the Alt+Shift+Space shortcut on a real big site, submit a task, Reply in the same chat, keep a draft across tuck and reopen, tuck with Esc and with a click outside, click the tucked pill to reopen the live transcript, Stop mid-run and read the "Stopped" label, then send an immediate follow-up, render a wide production table, open the side panel and confirm it shows the same chat, and trigger a hand-off card that says it waits on you.
3. Browser control and reading on real pages: multi-step \`browser_code\` interaction, an iframe (list frames, click inside one), one-call \`page.fillForm\`, \`page.act\` twice (the second must be cached with no model call) on Wikipedia or HN, \`page.observe\`, \`page.extract\`, \`page.read\` on a real page, \`graft crawl\` on a real site, web search, browsing memory (history, bookmarks, tabs), network capture (\`page.network.start\` then \`page.network.list\`), and the blocked-site rule (block a site, confirm the open is refused cleanly, unblock it).
4. Site to API and abilities on the fresh sites: map a live search or read endpoint, save a named read ability, run \`graft abilities test --all\`, confirm no cookie, bearer or API key is stored in the saved site files, replay the saved operation through \`graft call <site> <op> ... --transport page\` with zero model calls and no leaked tab (this is the $0 rung-0 replay), and export OpenAPI with \`graft export <site> --out <dir>\` then check \`openapi.json\` lists paths. When two fresh sites are listed above, both must pass.
5. Live MCP over stdio and Streamable HTTP: \`graft mcp\` over stdio (initialize, tools/list, a tools/call against every mapped site), then \`graft mcp token create\`, \`graft mcp --http --port <free>\` with a 401 before the token, an authenticated initialize/tools/list/tools/call, and \`graft mcp token revoke\` with a 401 afterwards. A write operation must never be the call target.
6. Boosts, watchers, recording and Keychain: save a boost on a real big site, reload the page to prove it applies and persists, then delete it; create a watcher, run it, confirm a skip reason and that a failing watcher appears in \`graft attention\`, then delete it; check a short \`graft record\` take produced a non-empty MP4 and deleted its raw frames; round-trip the macOS Keychain with \`graft signin grant|remove\` and confirm no dialog deadlock.
7. Hygiene: zero leaked tabs (\`graft tabs --json\`), zero duplicate bookmarks, no leftover automations, boosts or MCP tokens, and the daemon's event-loop blocks over the whole run.`;

/** The big-site sweep, rendered from the same roster the deterministic gauntlet uses. */
function sweepSection() {
  return `Real big-site sweep, honesty first:
${realSiteLines()}
- On every site that loads, run real Graft actions: read the main structured list or table, use the site's own search or a real in-page click, scroll, check console errors and network capture. Aim for at least ten live big sites, including heavy SPAs (Amazon, YouTube, GitHub, Wikipedia, HN, OpenLibrary, Apple, Flipkart).
- If a site shows a datacenter CAPTCHA, a Cloudflare challenge, a login wall, or HTTP 403/429/503, do not force it and do not call it a product failure: record \`blocked\` with the site, the evidence and its screenshot, then try another big site immediately. Never mark a blocked site as passed.`;
}

function runContext({
  site,
  secondSite,
  model,
  thinking,
  phaseSummary,
  screenshots,
  grid,
  uiGrid,
  sitesGrid,
  outDir,
}) {
  const shots = screenshots.length ? screenshots.join("\n- ") : "(none attached)";
  const mcpSites = secondSite ? `${site} and ${secondSite}` : site;
  return [
    "You are the autonomous QA pilot for Graft, a Chrome extension, daemon and CLI that lets an agent drive the user's real browser.",
    "You run as OpenCode Go's DeepSeek V4.1 Flash at high reasoning on macOS. You work on the machine and audit the product as a demanding, adversarial user: run it, try to break it, watch it, and look at every screenshot.",
    "",
    "This run:",
    `- Product model under test: ${model} (thinking ${thinking}). It is not you and you never change it.`,
    `- Fresh sites for Site-to-API and MCP: ${mcpSites}`,
    grid ? `- Contact sheet: ${grid}` : "- Contact sheet: not produced by the runner",
    uiGrid ? `- UI/UX contact sheet: ${uiGrid}` : "",
    sitesGrid ? `- Real-world sites contact sheet: ${sitesGrid}` : "",
    outDir ? `- Artifacts folder (save extra Retina glitch PNGs there): ${outDir}` : "",
    `- Phase summary produced by the deterministic runner: ${JSON.stringify(phaseSummary).slice(0, 7000)}`,
    `- Retina PNGs attached (absolute paths on this machine):\n- ${shots}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function glitchCaptureRule(outDir) {
  if (!outDir) return "";
  return `- Save every extra glitch capture as a Retina PNG under ${outDir}/screenshots (for example \`screencapture -x ${outDir}/screenshots/glitch-stop-wedge.png\`) so the next reader sees exactly what you saw.`;
}

/**
 * Build the full brief. Kept as section joins so each part stays readable and testable.
 */
export function buildQaBrief({
  site,
  secondSite,
  model,
  thinking,
  phaseSummary,
  screenshots,
  grid,
  uiGrid,
  sitesGrid,
  outDir,
}) {
  const vision = [VISION_RULES, glitchCaptureRule(outDir)].filter(Boolean).join("\n");
  return `${[
    runContext({
      site,
      secondSite,
      model,
      thinking,
      phaseSummary,
      screenshots,
      grid,
      uiGrid,
      sitesGrid,
      outDir,
    }),
    GROUND_RULES,
    ADVERSARIAL,
    sweepSection(),
    MATRIX,
    vision,
    SEVERITY,
    OUTPUT,
  ].join("\n\n")}\n`;
}

/** `opencode run` arguments: private server, OpenCode Go model, auto-approved tools, archived session. */
export function buildQaArgs({ model, files = [], prompt }) {
  const args = [
    "--standalone",
    "run",
    "--model",
    model,
    "--auto",
    "--archived",
    "--format",
    "json",
    "--title",
    "Graft macOS soak QA",
  ];
  for (const file of files) args.push("-f", file);
  args.push(prompt);
  return args;
}
