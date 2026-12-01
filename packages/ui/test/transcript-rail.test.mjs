import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatTranscript } from "../dist/chat-transcript.js";
import { TranscriptMessage } from "../dist/transcript-message.js";
import { TranscriptTurn } from "../dist/transcript-turn.js";

const entry = (id, role, text, stopReason) => ({
  entryId: id,
  parentEntryId: null,
  category: "message",
  timestamp: "2026-10-01T00:00:00Z",
  message: { role, content: [{ type: "text", text }], stopReason },
});

const turn = (index, question, answer) => [
  { kind: "entry", key: `u${index}`, entry: entry(`u${index}`, "user", question) },
  { kind: "entry", key: `a${index}`, entry: entry(`a${index}`, "assistant", answer, "stop") },
];

test("the transcript rail has one notch per user message, with a preview", () => {
  const rows = [
    ...turn(1, "Find a desk lamp", "The lamp is 25."),
    ...turn(2, "Now compare two", "Lamp A wins."),
  ];
  const html = renderToStaticMarkup(
    createElement(ChatTranscript, { rows, actionsDisabled: false }),
  );
  assert.equal((html.match(/transcript-rail-tick/g) ?? []).length, 2);
  assert.match(html, /Message 1 of 2: Find a desk lamp/);
  assert.match(html, /Message 2 of 2: Now compare two/);
});

test("an assistant answer puts Copy inline after the text and omits footer duration", () => {
  const paragraph = renderToStaticMarkup(
    createElement(TranscriptMessage, {
      row: { kind: "entry", key: "a1", entry: entry("a1", "assistant", "**23 orders**.", "stop") },
      actionsDisabled: false,
    }),
  );
  assert.doesNotMatch(paragraph, /message-actions|message-duration|Pin answer|Retry|⚡/);
  assert.match(
    paragraph,
    /<p><strong>23 orders<\/strong>\.<span class="inline-copy-anchor"><button[^>]*class="message-copy inline-copy"[^>]*aria-label="Copy assistant message"/,
  );

  const list = renderToStaticMarkup(
    createElement(TranscriptMessage, {
      row: {
        kind: "entry",
        key: "a2",
        entry: entry("a2", "assistant", "Items:\n\n- First\n- Second", "stop"),
      },
      actionsDisabled: false,
    }),
  );
  assert.match(list, /<li>Second<span class="inline-copy-anchor">/);

  const table = renderToStaticMarkup(
    createElement(TranscriptMessage, {
      row: {
        kind: "entry",
        key: "a3",
        entry: entry("a3", "assistant", "| A | B |\n|---|---|\n| 1 | 2 |", "stop"),
      },
      actionsDisabled: false,
    }),
  );
  assert.match(table, /<div class="message-copy-tail"><span class="inline-copy-anchor">/);
});

test("a finished tool turn keeps duration only in the turn header, never under the answer", () => {
  const doneEntry = {
    ...entry("a1", "assistant", "23 orders.", "stop"),
    timestamp: "1970-01-01T00:00:34.000Z",
  };
  const rows = [
    { kind: "entry", key: "u1", entry: entry("u1", "user", "Check orders") },
    {
      kind: "tool-group",
      key: "g1",
      group: {
        key: "g1",
        steps: [
          {
            key: "s1",
            toolCallId: "s1",
            toolName: "browser_tabs",
            arguments: {},
            state: "complete",
            partialResult: "",
            result: "[]",
            isError: false,
            startedAt: 1000,
            endedAt: 34_000,
          },
        ],
      },
    },
    { kind: "entry", key: "a1", entry: doneEntry },
  ];
  const html = renderToStaticMarkup(
    createElement(TranscriptTurn, { rows, actions: { actionsDisabled: false } }),
  );
  assert.match(html, /<span class="activity-duration">Worked for 33s<\/span>/);
  assert.doesNotMatch(html, /message-duration|for-assistant/);
  assert.match(html, /<p>23 orders\.<span class="inline-copy-anchor">/);
});
