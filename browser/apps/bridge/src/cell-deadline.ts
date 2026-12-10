import { completedActionsOf, completedActionsSummary } from "@browserkit/protocol";

type Json = Record<string, unknown>;

const remembered = new WeakMap<object, Json[]>();

/** The cell's last progress steps, kept off its shape for the deadline result. */
export function rememberSteps(cell: object, steps: unknown): void {
  if (Array.isArray(steps)) remembered.set(cell, steps as Json[]);
}

/** A deadline result naming what already reached the page, from the cell's last progress. */
export function deadlineResult(cell: object): Json {
  const lastSteps = remembered.get(cell);
  const completed = completedActionsOf(lastSteps);
  const suffix = lastSteps?.length ? ` ${completedActionsSummary(lastSteps)}` : "";
  return {
    error:
      "Browser code exceeded its deadline; that cell stopped and its realm was reset." + suffix,
    actions_completed: completed.length > 0,
    completedActions: completed,
  };
}
