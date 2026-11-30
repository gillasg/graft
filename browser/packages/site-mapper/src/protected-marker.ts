// The text form of a protected answer handle. A handle prints as this marker and an id, never as
// the value it guards, so a saved or shared file that carries the marker (or a `{{secret.…}}`
// template) is refused: it would point at a one-time secret that must never be written down.

export const PROTECTED_MARKER = "graft-protected:";

const SECRET_TEMPLATE = /\{\{\s*secret\.[^}]*\}\}/;

/** True when the text embeds a protected answer handle or a secret template. */
export function embedsProtectedAnswer(text: string): boolean {
  return text.includes(PROTECTED_MARKER) || SECRET_TEMPLATE.test(text);
}

/** Refuses a saved source (an ability's ways, a script) that embeds a protected answer. */
export function assertNoProtectedAnswer(label: string, source: unknown): void {
  const text = typeof source === "string" ? source : JSON.stringify(source ?? null);
  if (embedsProtectedAnswer(text))
    throw new Error(
      `PROTECTED_ANSWER: ${label} embeds a protected answer; ask for it at run time instead`,
    );
}
