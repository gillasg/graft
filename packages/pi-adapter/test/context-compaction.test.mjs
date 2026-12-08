import assert from "node:assert/strict";
import test from "node:test";
import {
  compactionTier,
  microCompact,
  MICRO_COMPACT,
  selectiveDigest,
} from "../dist/context-compaction.js";

const big = (n) => "x".repeat(n);
const result = (text, toolName = "browser_code") => ({
  role: "toolResult",
  toolName,
  content: [{ type: "text", text }],
});
const user = (text) => ({ role: "user", content: text });

function history(count, size = 20_000) {
  const messages = [user("find lamps")];
  for (let i = 0; i < count; i++)
    messages.push(
      { role: "assistant", content: [{ type: "toolCall", name: "browser_code" }] },
      result(big(size)),
    );
  return messages;
}

test("tier 1 keeps the recent results whole and cuts stale oversized ones to their head", () => {
  const messages = history(12);
  const { messages: out, state, changed } = microCompact(messages, { boundary: 0 });
  assert.equal(changed, true);
  assert.ok(state.boundary > 0);
  const results = out.filter((m) => m.role === "toolResult");
  for (const kept of results.slice(-MICRO_COMPACT.keepRecent))
    assert.equal(kept.content[0].text.length, 20_000);
  const cut = results[0].content[0].text;
  assert.ok(Buffer.byteLength(cut) < MICRO_COMPACT.headBytes + 200, "a cut result stays small");
  assert.match(cut, /cut from 20000 bytes/);
  // Size bound: the request shrinks.
  const size = (list) => Buffer.byteLength(JSON.stringify(list));
  assert.ok(size(out) < size(messages) * 0.6);
});

test("tier 1 keeps the cached prefix byte-identical until enough stale bytes pile up", () => {
  let messages = history(12);
  let first = microCompact(messages, { boundary: 0 });
  const prefix = JSON.stringify(first.messages.slice(0, first.state.boundary));
  // One more small turn: the boundary must not move, and the prefix is the same bytes.
  messages = [...messages, user("and the next page"), result(big(9_000))];
  const second = microCompact(messages, first.state);
  assert.equal(second.state.boundary, first.state.boundary);
  assert.equal(JSON.stringify(second.messages.slice(0, first.state.boundary)), prefix);
  // Many large turns later the boundary steps forward once, and the old prefix is still intact.
  for (let i = 0; i < 6; i++) messages.push(result(big(20_000)));
  const third = microCompact(messages, second.state);
  assert.ok(third.state.boundary > second.state.boundary);
  assert.equal(JSON.stringify(third.messages.slice(0, first.state.boundary)), prefix);
});

test("tier 1 leaves short histories untouched", () => {
  const messages = history(3);
  const out = microCompact(messages, { boundary: 0 });
  assert.equal(out.changed, false);
  assert.equal(out.state.boundary, 0);
});

test("tier 2 digests the trimmed middle; tier 3 for overflow, manual or a large middle", () => {
  const middle = [user("book a table for two"), result("ok: booked 8pm", "browser_code")];
  const prep = (messagesToSummarize) => ({
    firstKeptEntryId: "e9",
    messagesToSummarize,
    turnPrefixMessages: [],
    tokensBefore: 90_000,
    previousSummary: "Earlier: looked at menus.",
  });
  const two = compactionTier({ reason: "threshold", preparation: prep(middle) });
  assert.equal(two.tier, 2);
  assert.match(two.summary, /Earlier: looked at menus\./);
  assert.match(two.summary, /- User: book a table for two/);
  assert.match(two.summary, /- browser_code: ok: booked 8pm/);
  assert.equal(compactionTier({ reason: "overflow", preparation: prep(middle) }).tier, 3);
  assert.equal(compactionTier({ reason: "manual", preparation: prep(middle) }).tier, 3);
  const huge = Array.from({ length: 400 }, (_, i) => user(`message ${i} ${big(300)}`));
  assert.equal(compactionTier({ reason: "threshold", preparation: prep(huge) }).tier, 3);
  assert.equal(selectiveDigest(huge, undefined), undefined);
});
