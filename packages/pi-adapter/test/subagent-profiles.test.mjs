// Subagent profiles: light and main route to their model tier, the file search specialist keeps
// only read and search tools (and its guard refuses the rest), and notify_parent reaches the parent.
import assert from "node:assert/strict";
import test from "node:test";
import {
  READ_ONLY_TOOLS,
  SUBAGENT_PROFILES,
  createNotifyParentTool,
  profileAllowsTool,
  resolveSubagentProfile,
  restrictToolsForProfile,
  subagentProfileGuard,
} from "../dist/index.js";
import { createThreadTools } from "../dist/thread-tools.js";

const ALL = [
  "read",
  "grep",
  "find",
  "ls",
  "write",
  "edit",
  "bash",
  "browser_code",
  "extract",
  "create_thread",
  "notify_parent",
  "websearch",
].map((name) => ({ name }));

test("light routes to the light tier and main keeps the chat default", () => {
  assert.deepEqual(resolveSubagentProfile("light", { lightModel: "opencode/fast-1" }), {
    profile: "light",
    tier: "light",
    model: "opencode/fast-1",
    thinking: "minimal",
    tools: undefined,
  });
  const main = resolveSubagentProfile("main", { lightModel: "opencode/fast-1" });
  assert.equal(main.tier, "main");
  assert.equal(main.model, undefined);
  assert.equal(main.thinking, undefined);
  assert.equal(resolveSubagentProfile(undefined).profile, "main");
  const pinned = resolveSubagentProfile("light", { model: "a/b", thinking: "high" });
  assert.equal(pinned.model, "a/b");
  assert.equal(pinned.thinking, "high");
  assert.throws(() => resolveSubagentProfile("root"), /Unknown subagent profile/);
});

test("file_search_specialist keeps only read and search tools", () => {
  const kept = restrictToolsForProfile(ALL, "file_search_specialist").map((tool) => tool.name);
  assert.deepEqual(kept, ["read", "grep", "find", "ls", "notify_parent"]);
  assert.equal(SUBAGENT_PROFILES.file_search_specialist.readOnly, true);
  assert.equal(SUBAGENT_PROFILES.file_search_specialist.tier, "light");
  for (const name of READ_ONLY_TOOLS)
    assert.equal(profileAllowsTool("file_search_specialist", name), true);
  for (const name of ["write", "edit", "bash", "browser_code", "send_message_to_thread"])
    assert.equal(profileAllowsTool("file_search_specialist", name), false, name);
  assert.equal(restrictToolsForProfile(ALL, "main").length, ALL.length);
  assert.equal(restrictToolsForProfile(ALL, "light").length, ALL.length);
});

test("the profile guard blocks a mutating call and lets reads through", () => {
  let handler;
  subagentProfileGuard("file_search_specialist").factory({ on: (_event, fn) => (handler = fn) });
  assert.match(handler({ toolName: "bash", input: { command: "rm -rf /" } }).reason, /read-only/);
  assert.equal(handler({ toolName: "write", input: {} }).block, true);
  assert.equal(handler({ toolName: "grep", input: { pattern: "x" } }), undefined);
});

test("notify_parent delivers a structured notice to the parent", async () => {
  const sent = [];
  const tool = createNotifyParentTool("child-1", {
    notify: async (chatId, toolCallId, notice) => {
      sent.push({ chatId, toolCallId, notice });
      return JSON.stringify({ delivered: true });
    },
  });
  const result = await tool.execute("call-1", {
    kind: "result",
    message: "found 3 files",
    data: { files: ["a", "b", "c"] },
  });
  assert.deepEqual(sent, [
    {
      chatId: "child-1",
      toolCallId: "call-1",
      notice: { kind: "result", message: "found 3 files", data: { files: ["a", "b", "c"] } },
    },
  ]);
  assert.equal(result.content[0].text, '{"delivered":true}');
  const big = await tool.execute("call-2", {
    kind: "progress",
    message: "x",
    data: "y".repeat(70_000),
  });
  assert.match(big.content[0].text, /NOTICE_TOO_LARGE/);
  assert.equal(sent.length, 1);
  const orphan = await createNotifyParentTool("child-2").execute("c", {
    kind: "milestone",
    message: "m",
  });
  assert.match(orphan.content[0].text, /NO_PARENT/);
});

test("thread tools take a profile and route notify_parent through the host", async () => {
  const calls = [];
  const tools = createThreadTools("child", {
    execute: async (chatId, toolCallId, name, input) => {
      calls.push({ chatId, name, input });
      return "{}";
    },
    parentOf: (chatId) => (chatId === "child" ? "parent" : undefined),
  });
  assert.equal(
    createThreadTools("top", { execute: async () => "{}", parentOf: () => undefined }).some(
      (tool) => tool.name === "notify_parent",
    ),
    false,
    "a chat with no parent never sees notify_parent",
  );
  const create = tools.find((tool) => tool.name === "create_thread");
  assert.deepEqual(
    create.parameters.properties.profile.anyOf.map((item) => item.const),
    ["light", "main", "file_search_specialist"],
  );
  await tools
    .find((tool) => tool.name === "notify_parent")
    .execute("t1", { kind: "milestone", message: "half way" });
  assert.deepEqual(calls, [
    {
      chatId: "child",
      name: "notify_parent",
      input: { kind: "milestone", message: "half way" },
    },
  ]);
});
