import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { accountsCommandSpec, describeEntry } from "../dist/signin.js";
import { accountsTool, credentialTool, inboxTool, INBOX_TOOL } from "../dist/mcp-inbox.js";
import { describeWaiting } from "../dist/attention-cmd.js";

test("an account reads as site · username · sign-in method · who made it", () => {
  const entry = {
    profile: "default",
    host: "github.com",
    username: "me",
    source: "agent",
    hasTotp: true,
    updatedAt: "",
  };
  assert.equal(describeEntry(entry), "github.com · me · Password · Agent-created · 2FA");
  assert.equal(
    describeEntry({ ...entry, source: "granted", hasTotp: false, profile: "work" }),
    "github.com · me · Password · User-granted (work)",
  );
  assert.equal(
    describeEntry({ ...entry, authMethod: "google", hasTotp: false }),
    "github.com · me · Google · Agent-created",
  );
  assert.equal(
    describeEntry({ ...entry, authMethod: "phone-only", hasTotp: false }),
    "github.com · me · Phone only · Agent-created",
  );
});

test("graft accounts is graft signin under the side panel's name", () => {
  assert.equal(accountsCommandSpec.name, "accounts");
  assert.match(accountsCommandSpec.help, /graft accounts method <host> <username>/);
  assert.doesNotMatch(accountsCommandSpec.help, /graft signin/);
});

test("graft_accounts lists accounts and records a site's sign-in method, never a password", async () => {
  const directory = await mkdtemp(join(tmpdir(), "graft-accounts-tool-"));
  const saved = await accountsTool(
    {
      action: "set_method",
      host: "https://notion.so/login",
      username: "a@gmail.com",
      method: "google",
    },
    directory,
  );
  assert.equal(saved.account.authMethod, "google");
  const { accounts } = await accountsTool({ action: "list" }, directory);
  assert.equal(accounts.length, 1);
  assert.equal(JSON.stringify(accounts).includes('password"'), false);
  await assert.rejects(
    accountsTool({ action: "set_method", host: "x.io", username: "a", method: "sms" }, directory),
    /INVALID_INPUT/,
  );
  assert.equal(credentialTool("browser_code", {}), undefined);
});

test("graft attention lines say what waits, where, for whom and how long", () => {
  const line = describeWaiting(
    {
      id: "w1a2b3c4d5e",
      message: "Please sign in",
      kind: "auth",
      since: "2026-11-29T10:00:00.000Z",
      tabId: 12,
      url: "https://www.github.com/login",
      routineId: "r-1",
      routineTitle: "Daily check",
    },
    Date.parse("2026-11-29T10:04:30.000Z"),
  );
  assert.equal(
    line,
    "w1a2b3c4d5e · Please sign in [auth] · github.com (tab 12) · routine Daily check · 4m",
  );
});

test("graft_inbox offers send within the tier and needs a connected inbox", async () => {
  assert.ok(INBOX_TOOL.inputSchema.properties.action.enum.includes("send"));
  const directory = await mkdtemp(join(tmpdir(), "graft-inbox-tool-"));
  await assert.rejects(inboxTool({ action: "send", to: ["a@b.co"] }, directory), /NO_INBOX/);
  assert.deepEqual(await inboxTool({ action: "status" }, directory), { inboxes: [] });
  await assert.rejects(inboxTool({ action: "list" }, directory), /NO_INBOX/);
});
