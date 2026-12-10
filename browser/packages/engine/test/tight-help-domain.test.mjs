// Tight errors + lazy help: browser.help() is the compact index (full text only
// on help(topic)); per-domain notes and one-line site.* write contracts arrive
// once on domain entry; an in-page locator miss names similar visible controls.
import assert from "node:assert/strict";
import test from "node:test";
import { BrowserRealmServer } from "../dist/code-realm-server.js";

const key = (tabId) => ({
  clientInstanceId: "11111111-1111-4111-8111-111111111111",
  browserRunId: "22222222-2222-4222-8222-222222222222",
  tabId,
  tabIncarnation: "33333333-3333-4333-8333-43333333333" + (tabId % 10),
});
const tab = (tabId) => ({
  target: key(tabId),
  windowId: 1,
  index: 0,
  url: "https://shop.test/",
  title: "Shop",
  status: "complete",
  active: true,
  pinned: false,
  groupId: -1,
  documentEpoch: 1,
  mine: true,
});
const NOTE = "sort by price first (the note-text)";

function reply(request) {
  if (request.browserInfo) return { clientInstanceIds: [key(7).clientInstanceId] };
  if (request.op === "listTabs") return { kind: "tabs", focusedWindowId: 1, tabs: [tab(7)] };
  if (request.siteNotes && typeof request.siteNotes === "string") return NOTE;
  if (request.siteCapabilities)
    return {
      abilities: [],
      operations: [
        { name: "search", does: "read", inputs: ["q"] },
        { name: "buy", does: "write", inputs: ["item", "qty"] },
      ],
    };
  if (request.siteSkill) return [];
  if (request.op === "observe")
    return {
      kind: "semantic",
      target: request.target,
      url: "https://shop.test/",
      title: "Shop",
      documentEpoch: 1,
      snapshotId: "s1",
      nodes: [{ backendNodeId: 12, ref: "e12", role: "button", name: "Save changes" }],
    };
  if (request.op === "evaluate") {
    const expression = String(request.expression ?? "");
    if (expression.includes("var found = q("))
      return { __error: "TARGET_NOT_FOUND: no element matches" };
    // The similar-controls inspect: __anonymous strips its function name, so match
    // the selector body it runs instead.
    if (expression.includes("[role=searchbox]") && expression.includes("needle"))
      return {
        kind: "evaluate",
        data: {
          value: [
            { role: "button", name: "Save changes" },
            { role: "link", name: "Saved items" },
          ],
        },
      };
    return { kind: "evaluate", data: { value: null, changed: false } };
  }
  if (request.op) return { kind: "action", ok: true, target: request.target, outcome: "done" };
  return null;
}

function harness() {
  const server = new BrowserRealmServer();
  const waits = new Map();
  const socket = {
    readyState: 1,
    send(text) {
      const frame = JSON.parse(text);
      setImmediate(() => {
        if (frame.kind === "browser.realm.op.reply") return waits.get(frame.opId)?.(frame);
        const answered = frame.event.kind === "call" ? reply(frame.event.request) : { ok: true };
        // The realm link answers {value} (or a top-level error); the server forwards
        // frame.value to the worker, so a call's answer is wrapped once here.
        if (answered && answered.__error)
          return server.handle(
            { kind: "browser.realm.event.reply", eventId: frame.eventId, error: answered.__error },
            socket,
          );
        const value = frame.event.kind === "call" ? { value: answered } : { ok: true };
        server.handle({ kind: "browser.realm.event.reply", eventId: frame.eventId, value }, socket);
      });
    },
  };
  let sequence = 0;
  const cell = async (code) => {
    const opId = String(++sequence);
    const replyPromise = new Promise((resolve) => waits.set(opId, resolve));
    server.handle(
      {
        kind: "browser.realm.op",
        opId,
        op: { kind: "cell", cellId: `c${++sequence}`, chatId: "tight", code },
      },
      socket,
    );
    return (await replyPromise).value;
  };
  return { cell };
}

const { cell } = harness();

test("browser.help() is the compact index; help(topic) loads the full text on demand", async () => {
  const viaBrowser = await cell(`browser.help()`);
  const viaHelp = await cell(`help()`);
  assert.equal(viaBrowser.value, viaHelp.value);
  assert.match(viaBrowser.value, /Compact index only/);
  assert.match(viaBrowser.value, /Topics: .*forms/);
  assert.ok(viaBrowser.value.length < 4000, `compact: ${viaBrowser.value.length} chars`);
  const sites = await cell(`help('sites')`);
  assert.match(sites.value, /site\.write contracts arrive once, on first entry to the domain/);
  assert.ok(sites.value.length > viaBrowser.value.length);
});

test("per-domain notes and write contracts arrive once, on domain entry", async () => {
  const first = await cell(`await browser.page(7).state()`);
  assert.match(first.value, /Site notes for https:\/\/shop\.test\//);
  assert.match(first.value, /note-text/);
  assert.match(first.value, /site\.write\('shop\.test', 'buy', \{item, qty\}\)/);
  const second = await cell(`await browser.page(7).state()`);
  assert.doesNotMatch(second.value, /note-text/);
});

test("an in-page locator miss names up to five similar visible controls", async () => {
  const out = await cell(
    `await browser.page(7).getByRole('button', {name: 'Save changes'}).first().innerText()`,
  );
  assert.match(out.error ?? "", /TARGET_NOT_FOUND/);
  assert.match(out.error ?? "", /similar visible controls: button "Save changes"/);
});
