import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SPILL_PREVIEW_BYTES, spillToolResult } from "../dist/tool-output-spill.js";
import { decisionRequest, useDecisions } from "../dist/browser-host-requests.js";

test("text past 40 KB spills to the workspace with a 4 KB preview and its path", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "graft-spill-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const big = JSON.stringify({
    rows: Array.from({ length: 3000 }, (_, i) => ({ i, t: "row " + i })),
  });
  const out = await spillToolResult(
    workspace,
    "browser_code",
    [{ type: "text", text: big }],
    false,
  );
  const text = out[0].text;
  const path = /in (tool-output\/browser_code-[^ ]+\.txt)/.exec(text)[1];
  assert.ok(text.length < SPILL_PREVIEW_BYTES + 300);
  assert.equal(await readFile(join(workspace, path), "utf8"), big);
  assert.equal(
    await spillToolResult(workspace, "x", [{ type: "text", text: "small" }], false),
    undefined,
  );
});

test("a failed call's screenshots are captioned and saved", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "graft-spill-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const image = {
    type: "image",
    data: Buffer.from("png").toString("base64"),
    mimeType: "image/png",
  };
  const out = await spillToolResult(
    workspace,
    "browser_code",
    [{ type: "text", text: "step 3\nTARGET_NOT_FOUND: no Save button" }, image],
    true,
  );
  assert.equal(out.length, 3);
  assert.match(out[1].text, /Screenshot 1 when browser_code failed: TARGET_NOT_FOUND/);
  const saved = /saved as ([^)]+)\)/.exec(out[1].text)[1];
  assert.equal(await readFile(join(workspace, saved), "utf8"), "png");
  assert.deepEqual(out[2], image);
});

test("browser.decide requests reach the daemon's decision model with their owner", async () => {
  assert.equal(decisionRequest({ liveView: "list" }, "chat"), undefined);
  await assert.rejects(decisionRequest({ decide: { answer: {} } }, "chat"), /UNSUPPORTED/);
  const seen = [];
  useDecisions(async (context, owner) => {
    seen.push({ context, owner });
    return { answers: { answer: { type: "bool", probability: 0.9 } } };
  });
  const answer = await decisionRequest(
    { decide: { answer: { type: "bool" } }, about: { url: "u" } },
    "routine-check:r1",
  );
  assert.equal(answer.answers.answer.probability, 0.9);
  assert.deepEqual(seen[0], {
    context: { state: { url: "u" }, questions: { answer: { type: "bool" } } },
    owner: "routine-check:r1",
  });
  useDecisions(undefined);
});
