// `graft repl` runs the same browser code as a chat cell, but page.act / page.observe /
// page.extract answered NEEDS_MODEL there: the CLI host passed no model, so the plain-language
// step the chat can do failed with exit 1 on the macOS soak. The CLI host now answers with the
// daemon's own model, so both lanes take the same path.
import assert from "node:assert/strict";
import test from "node:test";
import { cliCall } from "../dist/core-browser.js";

const PAGE = '[30] textbox "Email"\n[31] checkbox "I agree"';

function modelHost(answer) {
  const calls = [];
  return {
    calls,
    modelCompleteTools: async (context) => {
      calls.push(context);
      return {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "choose-1",
            name: "choose",
            arguments: { actions: answer },
          },
        ],
      };
    },
  };
}

test("page.act in a CLI cell picks an element with the daemon's model", async () => {
  const host = modelHost([
    { id: "30", method: "fill", args: ["soak@example.test"], description: "Email field" },
  ]);
  const call = cliCall("chat-cli", "/tmp/graft-cli-workspace", host);
  const result = await call({
    locate: {
      instruction: "fill the email field",
      url: "https://example.com/",
      page: PAGE,
      mode: "act",
    },
  });
  assert.equal(host.calls.length, 1, "the model ran once");
  assert.match(host.calls[0].systemPrompt, /pick elements on a web page/);
  assert.ok(Array.isArray(host.calls[0].tools) && host.calls[0].tools.length > 0);
  assert.deepEqual(result, {
    actions: [
      { id: "30", method: "fill", args: ["soak@example.test"], description: "Email field" },
    ],
    twoStep: false,
  });
});

test("a CLI cell with no model host keeps the honest NEEDS_MODEL answer", async () => {
  const call = cliCall("chat-cli", "/tmp/graft-cli-workspace");
  await assert.rejects(
    () =>
      call({
        locate: {
          instruction: "click Continue",
          url: "https://example.com/",
          page: PAGE,
          mode: "act",
        },
      }),
    /NEEDS_MODEL/,
  );
});
