// Opt-in prompt blocks. The default system prompt never carries them: a run or routine that wants
// one names it, and the block rides on that run's own message. Attaching them to the message (not
// the system prompt) keeps the system prompt byte-identical, so the provider's prompt cache stays
// warm across runs that use different blocks.
//
// A routine opts in with a first instruction line such as
//   blocks: unattended_run, completion_verification
// which is taken off the instruction before the agent sees it.

export const PROMPT_BLOCKS = {
  follow_through:
    "Follow through: finish every part of the task in this run. Do not stop at a plan, a partial " +
    "result or a question you can answer yourself; when one approach fails, try the next before reporting.",
  unattended_run:
    "Unattended run: nobody is watching. Never ask the user and wait; pick the safe default, note " +
    "the choice in the result, and stop before any payment, send, delete or other irreversible step " +
    "(bu.handoff with {wait: false} queues it for the user).",
  proactive_mode:
    "Proactive mode: when you notice something the user would clearly want (a price drop, a reply " +
    "waiting, a broken step), mention it briefly in the result, without acting on it unasked.",
  completion_verification:
    "Before you answer, verify the outcome from the page or data itself (re-read the confirmation, " +
    "the saved value or the list) and say what you checked. Unverified: say so plainly.",
} as const;

export type PromptBlockName = keyof typeof PROMPT_BLOCKS;

export function isPromptBlock(name: string): name is PromptBlockName {
  return Object.hasOwn(PROMPT_BLOCKS, name);
}

/** The text of the named blocks, in a fixed order; empty when none are named. */
export function promptBlockText(names: readonly string[]): string {
  const wanted = new Set(names.filter(isPromptBlock));
  return (Object.keys(PROMPT_BLOCKS) as PromptBlockName[])
    .filter((name) => wanted.has(name))
    .map((name) => PROMPT_BLOCKS[name])
    .join("\n");
}

const DIRECTIVE = /^\s*blocks:\s*([a-z_,\s]+?)\s*(?:\n|$)/i;

/** Splits a leading `blocks: a, b` line off an instruction. Unknown names are ignored. */
export function parsePromptBlocks(instruction: string): {
  blocks: PromptBlockName[];
  instruction: string;
} {
  const match = DIRECTIVE.exec(instruction);
  if (!match) return { blocks: [], instruction };
  const blocks = (match[1] ?? "")
    .split(/[\s,]+/)
    .map((name) => name.toLowerCase())
    .filter(isPromptBlock);
  return {
    blocks: [...new Set(blocks)],
    instruction: instruction.slice(match[0].length).trimStart(),
  };
}

/** An instruction with its opted-in blocks attached after it. */
export function withPromptBlocks(instruction: string, extra: readonly string[] = []): string {
  const parsed = parsePromptBlocks(instruction);
  const text = promptBlockText([...parsed.blocks, ...extra]);
  return text ? `${parsed.instruction}\n\n${text}` : parsed.instruction;
}
