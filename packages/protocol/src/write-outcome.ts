// The write contract a failed write-capable MCP call carries in structuredContent.writeOutcome:
// whether the change reached the site and what the caller may do next. The browser servers
// produce it; Graft's MCP clients read it so a retry never runs blind.
import { z } from "zod";

export const WriteStatusSchema = z.enum([
  "not_attempted",
  "may_have_applied",
  "applied",
  "not_applied",
]);
export const RetryRuleSchema = z.enum(["never", "fix_input", "repeat", "re_read_first"]);

export const WriteOutcomeSchema = z.object({
  writeStatus: WriteStatusSchema,
  retryRule: RetryRuleSchema,
  message: z.string().max(2000),
  available: z.array(z.string().max(500)).max(50).optional(),
});
export type WriteOutcome = z.infer<typeof WriteOutcomeSchema>;

/** The write outcome in a tool result's structured content, when it carries a valid one. */
export function writeOutcomeOf(structuredContent: unknown): WriteOutcome | undefined {
  if (!structuredContent || typeof structuredContent !== "object") return undefined;
  const parsed = WriteOutcomeSchema.safeParse(
    (structuredContent as { writeOutcome?: unknown }).writeOutcome,
  );
  return parsed.success ? parsed.data : undefined;
}

/** One line for an error message: the status, the rule, and the valid options. */
export function writeOutcomeLine(outcome: WriteOutcome): string {
  const options = outcome.available?.length ? ` Available: ${outcome.available.join(", ")}.` : "";
  return `[writeStatus=${outcome.writeStatus} retryRule=${outcome.retryRule}] ${outcome.message}${options}`;
}
