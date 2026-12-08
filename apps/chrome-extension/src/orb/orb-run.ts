// The orb's run model is the shared one in @graft/ui (run-model.ts), so the island, the side panel
// and the chat transcript describe a run the same way. The orb keeps its own names for it.

export {
  applyEvent,
  boxLine,
  cursorSteps,
  describeTool,
  formatRunDuration as formatDuration,
  inferPath,
  initialRun,
  spotlightBox,
  summarize,
} from "@graft/ui";
export type {
  BoxLine,
  AgentRun as OrbRun,
  RunAction as OrbAction,
  RunBox as OrbBox,
  RunCursorStep as OrbCursorStep,
  RunPath as OrbPath,
  RunStatus as OrbStatus,
  RunStep as OrbStep,
} from "@graft/ui";

/** A run that has settled: finished or failed. */
export function runDone(run: { status: string }): boolean {
  return run.status === "done" || run.status === "error";
}
