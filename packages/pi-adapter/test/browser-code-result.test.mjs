import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBrowserCodeTool } from "../dist/browser-code-tool.js";

const target = {
  clientInstanceId: "8ab3251b-027a-46ee-9234-473eb32fe6c2",
  browserRunId: "90ca6c9f-1e95-44ba-8bb4-705cec61e5e8",
  tabId: 41,
  tabIncarnation: "fc62115c-286f-47c7-a018-1ef92f81e8a1",
};

async function runCell(cell, workspace) {
  const tool = createBrowserCodeTool("chat-1", async () => JSON.stringify(cell), workspace);
  return tool.execute("call-1", { code: "x" }, undefined, undefined);
}

test("a cell with a workspace names the run log it keeps", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "graft-cell-run-"));
  try {
    const result = await runCell(
      {
        output: "",
        steps: [
          {
            index: 0,
            action: {
              op: "openTab",
              clientInstanceId: target.clientInstanceId,
              url: "https://a.test/",
            },
            disposition: "completed",
            result: { kind: "tab", tab: { target, url: "https://a.test/" } },
          },
        ],
      },
      workspace,
    );
    const text = result.content[0].text;
    assert.match(text, /run log: runs\/.+\.json/);
    const [file] = await readdir(join(workspace, "runs"));
    const log = JSON.parse(await readFile(join(workspace, "runs", file), "utf8"));
    assert.deepEqual(log.hosts, ["a.test"]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("the model gets one line per step and the cell output, not the raw envelope", async () => {
  const result = await runCell({
    output: "Shop page",
    steps: [
      {
        index: 0,
        action: {
          op: "openTab",
          clientInstanceId: target.clientInstanceId,
          url: "https://a.test/",
        },
        disposition: "completed",
        result: { kind: "tab", tab: { target, url: "https://a.test/" } },
      },
      {
        index: 1,
        action: { op: "click", target, element: { kind: "backend", backendNodeId: 648 } },
        disposition: "failed",
        code: "TARGET_HIDDEN",
      },
      {
        result: {
          kind: "screenshot",
          screenshotId: "s",
          dataBase64: "AQID",
          mimeType: "image/png",
        },
      },
    ],
  });
  const text = result.content[0].text;
  assert.match(text, /\[did\] openTab https:\/\/a\.test\/ -> tab 41/);
  assert.match(text, /\[did\] click tab 41 648 FAILED TARGET_HIDDEN/);
  assert.match(text, /\[warn\] TARGET_HIDDEN/);
  assert.match(text, /output:\nShop page/);
  assert.match(text, /\[now\]/);
  assert.doesNotMatch(text, /tabIncarnation|operationId/);
  assert.deepEqual(result.content[1], { type: "image", data: "AQID", mimeType: "image/png" });
});

test("errors and offline signals stay visible to the model", async () => {
  const failed = await runCell({ output: "", error: "p.title is not a function", steps: [] });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /error: p\.title is not a function/);
  assert.match(failed.content[0].text, /await help\(\) lists what browser code can do/);
  // A hint from the runtime's real API replaces the pointer.
  const hinted = await runCell({
    output: "",
    error: "page.playwright.click is not a function\nHint: there is no page.playwright",
    steps: [],
  });
  assert.match(hinted.content[0].text, /Hint: there is no page\.playwright/);
  assert.doesNotMatch(hinted.content[0].text, /await help\(\)/);
  const offline = await createBrowserCodeTool("chat-1").execute("c", { code: "x" });
  assert.match(offline.content[0].text, /BROWSER_OFFLINE/);
});

test("a non-confirmed effect shows the model its next call", async () => {
  const result = await runCell({
    output: "",
    steps: [
      {
        index: 0,
        action: { op: "click", target, element: { kind: "backend", backendNodeId: 12 } },
        disposition: "completed",
        result: {
          kind: "action",
          effect: "suspected_noop",
          next: 'await bu.state({query: "Save"})',
        },
      },
    ],
  });
  assert.match(result.content[0].text, /\[next\] await bu\.state\(\{query: "Save"\}\)/);
});

test("an engine error shows the model its next call", async () => {
  const failed = await runCell({
    output: "",
    error: "TARGET_NOT_FOUND: no Save button",
    steps: [],
  });
  assert.match(failed.content[0].text, /Next: await bu\.state\(\)/);
  assert.equal(failed.content[0].text.includes("page.click"), false);
});

test("a Playwright text selector gets a CSS hint", async () => {
  const failed = await runCell({
    output: "",
    error:
      "CODE_ERROR: SyntaxError: Failed to execute 'querySelectorAll' on 'Document': 'button:has-text(\"SUBMIT\")' is not a valid selector.",
    steps: [],
  });
  assert.match(failed.content[0].text, /Hint: Playwright text selectors are not CSS/);
  assert.match(failed.content[0].text, /getByText/);
});

test("a mid-run failure says the click already completed and must not be repeated", async () => {
  const result = await runCell({
    output: "",
    error: "EXPECTATION_FAILED: thank-you text never appeared",
    actions_completed: true,
    completedActions: [
      {
        op: "click",
        label: 'click button "Pay now"',
        status: "completed",
        write: true,
        irreversible: true,
      },
    ],
    steps: [
      {
        index: 0,
        action: {
          op: "click",
          target,
          element: { kind: "locator", role: "button", name: "Pay now" },
        },
        disposition: "completed",
        result: { kind: "action", effect: "confirmed" },
      },
      {
        index: 1,
        action: { op: "evaluate", expression: "assert" },
        disposition: "failed",
        code: "EXPECTATION_FAILED",
      },
    ],
  });
  const text = result.content[0].text;
  assert.equal(result.isError, true);
  assert.match(text, /actions_completed: true/);
  assert.match(text, /Pay now/);
  assert.match(text, /irreversible/);
  assert.match(text, /do not repeat/i);
});

test("a failure before any action says actions_completed false, counted from the steps", async () => {
  const result = await runCell({
    output: "",
    error: "TARGET_NOT_FOUND: no Pay button",
    steps: [
      {
        index: 0,
        action: {
          op: "click",
          target,
          element: { kind: "locator", role: "button", name: "Pay now" },
        },
        disposition: "failed",
        code: "TARGET_NOT_FOUND",
      },
    ],
  });
  assert.match(result.content[0].text, /actions_completed: false/);
});

test("a cell that times out keeps the tab it opened in its trace actions", async () => {
  const tool = createBrowserCodeTool("chat-timeout", async (_chat, _call, input) => {
    input.codeCell.onProgress([
      {
        index: 0,
        action: {
          op: "openTab",
          clientInstanceId: target.clientInstanceId,
          url: "https://a.test/",
        },
        disposition: "completed",
        tStart: 10,
        tEnd: 20,
        result: { kind: "tab", tab: { target: { tabId: 88 } } },
      },
    ]);
    return JSON.stringify({ error: "TIMEOUT: browser code exceeded its deadline" });
  });
  const result = await tool.execute("call-1", { code: "x" }, undefined, undefined);
  assert.equal(result.isError, true);
  assert.deepEqual(
    result.details.actions.map((action) => [action.kind, action.tabId]),
    [["openTab", 88]],
  );
});
