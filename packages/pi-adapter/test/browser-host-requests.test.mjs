import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentVault, OsKeychain } from "@browserkit/credentials";
import { fakeKeychain } from "../../../browser/packages/credentials/test/fake-keychain.mjs";
import { createBrowserCodeTool } from "../dist/browser-code-tool.js";

// Agent Accounts's answer goes from the machine to the browser engine, which types it into
// the page. It must never be recorded by Graft: not in the tool result the model rereads, not in
// its details (the trace's steps), and not in a progress update.

const PASSWORD = "hunter2-credential-secret";

test("a credential or site-rules answer never lands in a result, step or progress update", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "graft-signin-"));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const previousHome = process.env.BROWSERKIT_HOME;
  process.env.BROWSERKIT_HOME = dataDirectory;
  t.after(() => {
    if (previousHome === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previousHome;
  });
  await fakeKeychain(t);
  await new AgentVault(dataDirectory, new OsKeychain({ directory: dataDirectory })).grant({
    host: "https://shop.example/login",
    username: "me@example.com",
    password: PASSWORD,
  });
  const rules = { blocked: ["blocked.example"], only: ["bank.example"], allow: ["shop.example"] };

  let credential;
  let siteRules;
  const updates = [];
  const run = async (_chatId, _toolCallId, input) => {
    const cell = input.codeCell;
    credential = await cell.onCall({ credential: "login", url: "https://shop.example/login" });
    siteRules = await cell.onCall({ siteRules: true });
    cell.onProgress([
      { index: 0, action: { op: "fill", target: { tabId: 7 } }, disposition: "completed" },
    ]);
    return JSON.stringify({
      output: "Signed in as me@example.com",
      value: { signedIn: true, provider: "Agent Accounts" },
      steps: [
        {
          index: 0,
          action: { op: "fill", target: { tabId: 7 } },
          disposition: "completed",
          result: { kind: "ok" },
        },
      ],
    });
  };
  const tool = createBrowserCodeTool("chat-1", run, undefined, undefined, {
    siteRules: () => rules,
  });

  const result = await tool.execute("call-1", { code: "await bu.signIn()" }, undefined, (update) =>
    updates.push(update),
  );

  // The engine got the real login and the rules...
  assert.equal(credential.provider, "Agent Accounts");
  assert.equal(credential.logins[0]?.password, PASSWORD);
  assert.deepEqual(siteRules, rules);
  assert.ok(updates.length > 0, "the cell reported progress");

  // ...and Graft kept none of it.
  const recorded = JSON.stringify([result.content, result.details, updates]);
  assert.ok(!recorded.includes(PASSWORD), "the password is not recorded");
  assert.doesNotMatch(recorded, /bank\.example|blocked\.example|test-session/);
  assert.match(recorded, /Signed in as me@example\.com/);
});
