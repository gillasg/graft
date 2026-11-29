import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeEntry } from "../dist/signin.js";
import { inboxTool, INBOX_TOOL } from "../dist/mcp-inbox.js";

test("an account reads as site · username · who made it", () => {
  const entry = {
    profile: "default",
    host: "github.com",
    username: "me",
    source: "agent",
    hasTotp: true,
    updatedAt: "",
  };
  assert.equal(describeEntry(entry), "github.com · me · Agent-created · 2FA");
  assert.equal(
    describeEntry({ ...entry, source: "granted", hasTotp: false, profile: "work" }),
    "github.com · me · User-granted (work)",
  );
});

test("graft_inbox offers send within the tier and needs a connected inbox", async () => {
  assert.ok(INBOX_TOOL.inputSchema.properties.action.enum.includes("send"));
  const directory = await mkdtemp(join(tmpdir(), "graft-inbox-tool-"));
  await assert.rejects(inboxTool({ action: "send", to: ["a@b.co"] }, directory), /NO_INBOX/);
  assert.deepEqual(await inboxTool({ action: "status" }, directory), { inboxes: [] });
  await assert.rejects(inboxTool({ action: "list" }, directory), /NO_INBOX/);
});
