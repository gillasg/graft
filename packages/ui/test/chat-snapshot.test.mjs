import test from "node:test";
import assert from "node:assert/strict";
import {
  snapshotFileName,
  snapshotHtml,
  snapshotMarkdown,
  snapshotTurns,
} from "../dist/chat-snapshot.js";

const rows = [
  {
    kind: "entry",
    key: "u1",
    entry: {
      entryId: "u1",
      category: "message",
      timestamp: "2026-12-08T10:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "Book a table <today>" }] },
    },
  },
  {
    kind: "entry",
    key: "a1",
    entry: {
      entryId: "a1",
      category: "message",
      timestamp: "2026-12-08T10:00:05.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", text: "private reasoning" },
          { type: "text", text: "Done — 8pm for two." },
        ],
      },
    },
  },
];

test("a snapshot keeps the conversation and leaves thinking and tools out", () => {
  const turns = snapshotTurns(rows);
  assert.deepEqual(
    turns.map((turn) => turn.role),
    ["user", "assistant"],
  );
  assert.equal(turns[0].text, "Book a table <today>");
  assert.equal(turns[1].text, "Done — 8pm for two.");
});

test("Markdown is a plain transcript anyone can read", () => {
  const markdown = snapshotMarkdown("Dinner", rows);
  assert.match(markdown, /^# Dinner/);
  assert.match(markdown, /\*\*You\*\*/);
  assert.match(markdown, /Book a table <today>/);
  assert.match(markdown, /\*\*Graft\*\*/);
  assert.doesNotMatch(markdown, /private reasoning/);
});

test("the HTML snapshot is self-contained, escaped and script-free", () => {
  const html = snapshotHtml("Dinner", rows);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Book a table &lt;today&gt;/);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /private reasoning/);
});

test("a file name is safe on every disk", () => {
  assert.equal(snapshotFileName("Dinner / Table: for two?", "md"), "dinner-table-for-two.md");
  assert.equal(snapshotFileName("", "html"), "graft-chat.html");
});
