import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

// The cursor box and side panel fixes from the logged-in site soak: one chat per site, the box and
// the panel on the same chat, Esc, click away, drafts kept, keyboard summons, the Reply field never
// stuck, the "Stopped" label, and tables that never break a word.

async function load(entry) {
  const directory = await mkdtemp(join(tmpdir(), "graft-box-soak-"));
  const outfile = join(directory, "entry.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
  });
  const module = await import(pathToFileURL(outfile).href);
  await rm(directory, { recursive: true, force: true });
  return module;
}

const rules = await load("../src/orb/orb-box-rules.ts");
const site = await load("../src/context-site-watch.ts");
const turn = await load("../../../packages/ui/src/transcript-turn.tsx");
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("a box opened on another site starts a fresh chat instead of the old answer", () => {
  const mmt = { site: "makemytrip.com", running: false };
  assert.deepEqual(rules.chatOnOpen({ ...mmt, last: "reddit-chat", lastSite: "reddit.com" }), {
    borrowed: false,
  });
  assert.deepEqual(rules.chatOnOpen({ ...mmt, own: "reddit-chat", ownSite: "reddit.com" }), {
    borrowed: false,
  });
  // Saved before sites were kept: treated as another site.
  assert.deepEqual(rules.chatOnOpen({ ...mmt, last: "old" }), { borrowed: false });
});

test("same-site follow-ups and a run still going keep their chat", () => {
  assert.deepEqual(
    rules.chatOnOpen({ site: "screener.in", running: false, own: "c1", ownSite: "screener.in" }),
    { chatId: "c1", borrowed: false },
  );
  // A tab that never had a chat starts fresh: another tab's same-site chat is never pulled
  // across, so a first message here cannot land in that tab's work.
  assert.deepEqual(
    rules.chatOnOpen({ site: "screener.in", running: false, last: "c2", lastSite: "screener.in" }),
    { borrowed: false },
  );
  assert.deepEqual(
    rules.chatOnOpen({ site: "airbnb.co.in", running: true, own: "c3", ownSite: "github.com" }),
    { chatId: "c3", borrowed: false },
  );
  assert.deepEqual(rules.chatOnOpen({ site: "a.com", running: false, own: "" }), {
    borrowed: false,
  });
  assert.equal(rules.siteOf("https://www.github.com/x"), "github.com");
  assert.equal(rules.siteOf("chrome-extension://abc/x"), "");
});

test("the side panel's + gives the box a blank chat too, and its switch is followed", () => {
  const base = { before: "c1", boxChat: "c1", busy: false };
  assert.deepEqual(rules.followPanel({ ...base, after: undefined }), { follow: true });
  assert.deepEqual(rules.followPanel({ ...base, after: "c2" }), { follow: true, chatId: "c2" });
  // Mid-send, or a panel that was on another chat: the box stays put.
  assert.deepEqual(rules.followPanel({ ...base, after: undefined, busy: true }), { follow: false });
  assert.deepEqual(rules.followPanel({ ...base, before: "c9", after: undefined }), {
    follow: false,
  });
  assert.deepEqual(rules.followPanel({ ...base, after: "c1" }), { follow: false });
});

test("Esc stops a run going on, else tucks the open box", () => {
  assert.equal(rules.escapeAction({ running: true, open: true }), "stop");
  assert.equal(rules.escapeAction({ running: true, open: false }), "stop");
  assert.equal(rules.escapeAction({ running: false, open: true }), "hide");
  assert.equal(rules.escapeAction({ running: false, open: false }), "none");
});

test("after an answer, a page change tucks the box; a run or Teach keeps it", () => {
  assert.equal(rules.tuckOnPageChange({ open: true, state: "done", layout: "answer" }), true);
  assert.equal(rules.tuckOnPageChange({ open: true, state: "working", layout: "working" }), false);
  assert.equal(rules.tuckOnPageChange({ open: true, state: "done", layout: "teach" }), false);
  assert.equal(rules.tuckOnPageChange({ open: false, state: "done", layout: "answer" }), false);
});

test("a keyboard summon never grabs the element under an idle mouse pointer", () => {
  const pointed = { label: "Travel Insurance", selection: false };
  const selected = { label: "picked text", selection: true };
  assert.equal(rules.summonTarget(true, pointed), undefined);
  assert.equal(rules.summonTarget(true, selected), selected);
  assert.equal(rules.summonTarget(false, pointed), pointed);
  assert.equal(rules.summonTarget(true, undefined), undefined);
});

test("a draft is kept per tab when the box is toggled shut", () => {
  assert.equal(rules.keptDraft("half a question"), "half a question");
  assert.equal(rules.keptDraft("   "), "");
  assert.equal(rules.keptDraft("x".repeat(9000)).length, rules.DRAFT_MAX);
  assert.notEqual(rules.draftKey(1), rules.draftKey(2));
});

test("a draft survives the composer remounting behind another face of the box", async () => {
  const page = await read("../src/orb/orb-page.ts");
  // The composer unmounts for the working bar, a hand-off and the transcript; a remount reads
  // model.draft, so every keystroke must reach it as well as the tab's stored draft.
  assert.match(
    page,
    /draft: \(text\) => \{\n\s*model\.draft = text;\n\s*saveDraft\(tabId, text\);/,
  );
  const view = await read("../src/orb/orb-view.tsx");
  assert.match(view, /defaultValue=\{model\.draft \?\? ""\}/);
});

test("a hand-off shows whether the page's card or the box itself asks", async () => {
  const watch = await load("../src/orb/orb-handoff-watch.ts");
  assert.equal(watch.handoffShowing({ boxHandoff: true, askOnPage: false }), true);
  assert.equal(watch.handoffShowing({ boxHandoff: false, askOnPage: true }), true);
  assert.equal(watch.handoffShowing({ boxHandoff: false, askOnPage: false }), false);
  // The overlay marks both cases on its host, and the CSS still hides the frame only for the
  // page's own card (data-handoff), never for the box's own ask.
  const overlay = await read("../src/orb/orb-overlay.ts");
  assert.match(overlay, /toggleAttribute\(\s*"data-ask"/);
  assert.match(overlay, /toggleAttribute\("data-handoff", aside\)/);
  const style = await read("../src/orb/orb-overlay-style.ts");
  assert.match(style, /:host\(\[data-handoff\]\) iframe/);
  assert.doesNotMatch(style, /:host\(\[data-ask\]\)/);
});

test("the Reply field is held only while a message is handed over", () => {
  assert.ok(rules.SEND_HOLD_MS > 0 && rules.SEND_HOLD_MS <= 30_000);
});

test("the box page frees Reply after an answer and wires Esc, draft and the panel", async () => {
  const page = await read("../src/orb/orb-page.ts");
  assert.match(page, /setTimeout\(freeComposer, SEND_HOLD_MS\)/);
  assert.match(page, /if \(done\(run\)\) freeComposer\(\)/);
  assert.match(page, /session\.stop\(\)/);
  assert.match(page, /\{ capture: true \}/);
  assert.match(page, /saveDraft\(tabId, text\)/);
  assert.match(page, /watchPanel\(tabId/);
  const view = await read("../src/orb/orb-view.tsx");
  assert.match(view, /defaultValue=\{model\.draft/);
  assert.match(view, /event\.stopPropagation\(\);\n\s*enter\(/);
});

test("clicks away are heard as pointer, mouse and touch; Esc on the page stops or tucks", async () => {
  const parts = await read("../src/orb/orb-overlay-parts.ts");
  assert.match(parts, /"pointerdown", "mousedown", "touchstart"/);
  const overlay = await read("../src/orb/orb-overlay.ts");
  assert.match(overlay, /document\.addEventListener\(kind, this\.clickAway, true\)/);
  assert.match(overlay, /document\.addEventListener\("focusin", this\.focusMoved, true\)/);
  assert.match(overlay, /message\.kind === "graft\.orb\.expand"\) this\.showBubble\(true\)/);
  const content = await read("../src/orb/orb-content.ts");
  assert.match(content, /overlay\.escapeAction\(\)/);
  assert.match(content, /kind: CURSOR_STOP/);
  assert.match(content, /captureSummon\(keyboard\)/);
});

test("the panel drops an `@ site` chip once the active tab is on another site", () => {
  assert.equal(
    site.contextOffSite("https://github.com/cypress-io", "https://www.screener.in/"),
    true,
  );
  assert.equal(site.contextOffSite("https://github.com/a", "https://github.com/b"), false);
  assert.equal(site.contextOffSite(undefined, "https://screener.in/"), false);
  assert.equal(site.contextOffSite("https://github.com/a", "chrome://newtab/"), false);
});

test("a stopped turn says Stopped", () => {
  const entry = (role, stopReason) => ({
    kind: "entry",
    entry: { message: { role, ...(stopReason ? { stopReason } : {}) } },
  });
  assert.equal(turn.turnStopped([entry("user"), entry("assistant", "aborted")]), true);
  assert.equal(turn.turnStopped([entry("user"), entry("assistant", "stop")]), false);
  assert.equal(turn.turnStopped([entry("user")]), false);
});

test("tables scroll sideways instead of breaking words", async () => {
  const chat = await read("../chat.css");
  const orb = await read("../orb.css");
  assert.match(chat, /\.message-markdown table \{[^}]*width: max-content/);
  assert.match(chat, /overflow-wrap: break-word/);
  assert.doesNotMatch(orb, /\.isl-table[^{]*\{[^}]*overflow-wrap: anywhere/);
  assert.doesNotMatch(chat + orb, /break-all/);
});

test("the side panel paints its cached chats before the daemon answers", async () => {
  const panel = await read("../src/sidepanel-page.ts");
  assert.match(panel, /void hydrateEarly\(\);\nconst reconnect/);
});
