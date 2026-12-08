// The instant chips a fresh selection earns. Rules only, so the choice is testable without a page.

export type TargetKind = "text" | "code" | "image";
export type InstantAction = "summarize" | "translate" | "rewrite" | "copy-code" | "search-image";
export interface InstantChip {
  action: InstantAction;
  label: string;
}

/**
 * Text gets the reading verbs, a code block gets Copy code first, and an image gets Search image.
 * Nothing else appears: five named chips are the whole vocabulary.
 */
/** The request a chip sends, or undefined when the chip acts locally (Copy code). */
export function instantPrompt(action: InstantAction, text: string): string | undefined {
  const clean = text.trim();
  if (!clean || action === "copy-code") return undefined;
  const quoted = `“${clean.slice(0, 400)}${clean.length > 400 ? "…" : ""}”`;
  if (action === "search-image")
    return `Find this image on the web and tell me what it shows: ${quoted}`;
  if (action === "translate") return `Translate this into English, keeping the meaning: ${quoted}`;
  if (action === "rewrite") return `Rewrite this in place, clearer and shorter: ${quoted}`;
  return `Summarize this: ${quoted}`;
}

export function instantChips(kind: TargetKind | undefined): InstantChip[] {
  if (kind === "image") return [{ action: "search-image", label: "Search image" }];
  if (kind === "code")
    return [
      { action: "copy-code", label: "Copy code" },
      { action: "rewrite", label: "Rewrite in place" },
      { action: "translate", label: "Translate" },
    ];
  return [
    { action: "summarize", label: "Summarize" },
    { action: "translate", label: "Translate" },
    { action: "rewrite", label: "Rewrite in place" },
    { action: "search-image", label: "Search image" },
  ];
}
