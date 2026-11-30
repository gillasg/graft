import {
  writeFactsFromOutput,
  writeFailureOutcome,
  type WriteOutcome,
} from "@browserkit/engine/write-outcome";

/** A failed browser call carries the write contract: did the change reach the site, and what next. */
export function writeOutcomeFields(result: {
  output?: unknown;
  error?: unknown;
}): { structuredContent: { writeOutcome: WriteOutcome } } | Record<string, never> {
  if (!result.error) return {};
  const facts = writeFactsFromOutput(String(result.output ?? ""), String(result.error));
  return { structuredContent: { writeOutcome: writeFailureOutcome(facts) } };
}
