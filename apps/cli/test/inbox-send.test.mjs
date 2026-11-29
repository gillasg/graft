import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inboxCommand } from "../dist/inbox-cmd.js";
import { inboxTool } from "../dist/mcp-inbox.js";

// `graft inbox send` and graft_inbox send: the tier decides at once, with no prompt on any tier.
// The servers point nowhere: a refusal comes before any connection or keychain read.
async function connected(tier) {
  const directory = await mkdtemp(join(tmpdir(), "graft-inbox-send-"));
  const endpoint = { host: "127.0.0.1", port: 9, security: "plain" };
  const record = {
    address: "agent@example.org",
    preset: "custom",
    imap: endpoint,
    smtp: endpoint,
    tier,
    allow: [],
    block: [],
    connectedAt: new Date().toISOString(),
  };
  await writeFile(
    join(directory, "agent-inbox.json"),
    JSON.stringify({ version: 1, inboxes: [record] }),
  );
  return directory;
}

const args = {
  positional: ["send"],
  flags: { to: "bob@corp.dev", subject: "Hi", body: "Hello" },
};

for (const tier of ["otp_verification", "read_draft"]) {
  test(`${tier}: send fails with the tier error, never a prompt`, async () => {
    const directory = await connected(tier);
    const home = process.env.BROWSERKIT_HOME;
    process.env.BROWSERKIT_HOME = directory;
    try {
      await assert.rejects(inboxCommand(args), /^Error: INBOX_PERMISSION/);
      await assert.rejects(
        inboxTool({ action: "send", to: ["bob@corp.dev"], subject: "s", body: "b" }, directory),
        /^Error: INBOX_PERMISSION/,
      );
    } finally {
      if (home === undefined) delete process.env.BROWSERKIT_HOME;
      else process.env.BROWSERKIT_HOME = home;
    }
  });
}
