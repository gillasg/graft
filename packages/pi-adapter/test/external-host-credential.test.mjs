import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentVault, OsKeychain } from "@browserkit/credentials";
import { fakeKeychain } from "../../../browser/packages/credentials/test/fake-keychain.mjs";
import { runExternalTool } from "../dist/external-tools.js";

// An outside MCP session signs in the same way, and its tool result must not carry the password.

const PASSWORD = "external-host-credential-secret";

test("an external session's result never carries the credential", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "graft-ext-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previous = process.env.BROWSERKIT_HOME;
  process.env.BROWSERKIT_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previous;
  });
  await fakeKeychain(t);
  await new AgentVault(home, new OsKeychain({ directory: home })).grant({
    host: "https://shop.example/",
    username: "me@example.com",
    password: PASSWORD,
  });
  let credential;
  const run = async (_chatId, _toolCallId, input) => {
    credential = await input.codeCell.onCall({
      credential: "login",
      url: "https://shop.example/",
    });
    return JSON.stringify({
      value: { signedIn: Boolean(credential) },
      output: "Signed in.",
      steps: [],
    });
  };

  const result = await runExternalTool(
    {
      sessionDirectory: join(home, "data", "pi-sessions"),
      agentDirectory: undefined,
      preferredInitialModel: undefined,
    },
    run,
    "browser_code",
    "session-1",
    { code: "await bu.signIn()" },
  );

  assert.equal(credential.logins[0]?.password, PASSWORD, "the engine got the real login");
  assert.ok(!JSON.stringify(result).includes(PASSWORD), "the tool result kept none of it");
  assert.match(JSON.stringify(result), /signedIn/);
});
