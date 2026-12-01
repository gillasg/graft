// A second sign-in: a code or verification screen that appears mid-run, after a navigation or a
// search, rather than at the start. It is recorded as its own step and replayed by calling
// `ensureSignedIn()` straight after the step that reaches it. It may never run between a write's
// commit and the read-back that verifies it, and a screen that would send the password somewhere
// other than the page's own origin, or in the URL itself, is refused.

export type RunStepKind = "navigate" | "read" | "act" | "commit" | "read-back" | "sign-in";

export interface RunStep {
  kind: RunStepKind;
  /** For a read-back, the index of the commit it verifies. */
  verifies?: number;
}

export interface SignInScreen {
  /** The page showing the screen. */
  pageUrl: string;
  /** Where the form posts. */
  action?: string;
  method?: string;
  fields: readonly ("password" | "code" | "username" | "answer")[];
}

export interface SecondSignInStep {
  kind: "sign-in";
  /** Index of the step that reaches the screen; sign-in runs right after it. */
  after: number;
  screen: SignInScreen;
}

export class SecondSignInRefused extends Error {
  readonly code = "second_sign_in_refused";
}

export class SessionNotKept extends Error {
  readonly code = "session_not_kept";
}

/** Refuses a second sign-in placed between a commit and its read-back. */
export function checkSignInPlacement(steps: readonly RunStep[], after: number): void {
  if (after < 0 || after >= steps.length)
    throw new SecondSignInRefused(`no step ${after} to sign in after`);
  steps.forEach((step, index) => {
    if (step.kind !== "read-back" || step.verifies === undefined) return;
    if (step.verifies <= after && after < index)
      throw new SecondSignInRefused(
        `a sign-in after step ${after} would sit between commit ${step.verifies} and its read-back ${index}`,
      );
  });
}

/** Refuses a screen that would post a password off the page's origin or inside its URL. */
export function checkSignInScreen(screen: SignInScreen): void {
  if (!screen.fields.includes("password")) return;
  const page = new URL(screen.pageUrl);
  const action = new URL(screen.action ?? screen.pageUrl, page);
  if (action.origin !== page.origin)
    throw new SecondSignInRefused(`the password would be sent to ${action.origin}`);
  if ((screen.method ?? "post").toLowerCase() === "get")
    throw new SecondSignInRefused("the password would be sent in the URL");
}

/** Places a recorded second sign-in into a run, or refuses it. */
export function insertSecondSignIn(steps: readonly RunStep[], signIn: SecondSignInStep): RunStep[] {
  checkSignInPlacement(steps, signIn.after);
  checkSignInScreen(signIn.screen);
  const next = steps.map((step) => ({ ...step }));
  next.splice(signIn.after + 1, 0, { kind: "sign-in" });
  return next.map((step) =>
    step.verifies !== undefined && step.verifies > signIn.after
      ? { ...step, verifies: step.verifies + 1 }
      : step,
  );
}

/** Runs the sign-in check; a failure is fatal and never swallowed. */
export async function ensureSignedIn(check: () => Promise<boolean> | boolean): Promise<void> {
  let kept: boolean;
  try {
    kept = await check();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new SessionNotKept(`the session was not kept: ${reason}`);
  }
  if (!kept) throw new SessionNotKept("the session was not kept after the second sign-in");
}

/** The live guard: refuses while a commit awaits read-back, then runs the sign-in check. */
export async function guardedSignIn(
  fence: { beforeSignIn(): void },
  check: () => Promise<boolean> | boolean,
): Promise<void> {
  try {
    fence.beforeSignIn();
  } catch (error) {
    throw new SecondSignInRefused(error instanceof Error ? error.message : String(error));
  }
  await ensureSignedIn(check);
}
