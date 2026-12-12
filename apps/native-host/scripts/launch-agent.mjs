// launchctl failure wording, in one place so install.mjs can say what a bootstrap failure
// meant instead of surfacing launchctl's bare errno line. Pure: testable without a Mac.

/**
 * One line saying what a `launchctl bootstrap` failure meant, for the install log. Error 5
 * (EIO, "Input/output error") is the usual shape when the previous job is still unloading
 * after bootout or is already loaded, which is why install.mjs waits for the label to vanish
 * before bootstrapping and only then falls back to `load -w`.
 */
export function describeBootstrapFailure(error) {
  const pieces = [error?.stderr, error?.stdout, error?.message]
    .filter((piece) => typeof piece === "string" && piece.trim())
    .map((piece) => piece.trim());
  const text = pieces.join("\n");
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => /bootstrap|input\/output/i.test(part)) ??
    pieces[0] ??
    "unknown error";
  if (/\b5:\s*Input\/output error\b|Bootstrap failed: 5\b/i.test(text))
    return (
      `launchctl bootstrap failed (error 5, Input/output error: ${line}); ` +
      "the previous daemon job may still have been unloading or was already loaded. " +
      "Falling back to launchctl load -w."
    );
  return `launchctl bootstrap failed (${line}); falling back to launchctl load -w.`;
}
