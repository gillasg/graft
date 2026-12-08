import assert from "node:assert/strict";
import test from "node:test";
import {
  PROMPT_BLOCKS,
  parsePromptBlocks,
  promptBlockText,
  withPromptBlocks,
} from "../dist/prompt-blocks.js";

test("no blocks named: the instruction is unchanged", () => {
  assert.equal(withPromptBlocks("Check the lamp price."), "Check the lamp price.");
  assert.equal(promptBlockText([]), "");
});

test("a blocks line opts in, is removed, and unknown names are ignored", () => {
  const parsed = parsePromptBlocks(
    "blocks: unattended_run, nope, completion_verification\nCheck it.",
  );
  assert.deepEqual(parsed, {
    blocks: ["unattended_run", "completion_verification"],
    instruction: "Check it.",
  });
  const text = withPromptBlocks("blocks: completion_verification follow_through\nDo it.");
  assert.ok(text.startsWith("Do it.\n\n"));
  // Fixed order regardless of how they were named.
  assert.ok(
    text.indexOf(PROMPT_BLOCKS.follow_through) <
      text.indexOf(PROMPT_BLOCKS.completion_verification),
  );
});

test("every block is short", () => {
  for (const text of Object.values(PROMPT_BLOCKS)) assert.ok(Buffer.byteLength(text) < 400);
});
