// Values a capture never holds in the clear: a sealed-secret handle the engine hands out in
// place of a secret (`graft-sealed:<id>`, as in the protocol's SEALED_HANDLE) and the scrubber's
// `<redacted>` marker. Replaying one sends garbage; seeing one means a secret was there.

export const SEALED_HANDLE = /graft-sealed:[a-z0-9]{12}/;

/** True for a sealed handle or a value the scrubber redacted. */
export function isSealedValue(value: string | undefined): boolean {
  return value !== undefined && (SEALED_HANDLE.test(value) || value.includes("<redacted>"));
}

/**
 * A name the capture never held in the clear: a sealed handle or a scrubber placeholder. Such a
 * value is a label, not an identifier: a cookie or header scheme built from one could never be
 * called, so it is dropped instead of saved into the model.
 */
export const PLACEHOLDER_NAME =
  /graft-sealed:[a-z0-9]{12}|<redacted>|^\[(set|redacted|masked|hidden|empty|unset|session)\]$/i;

export function isPlaceholderName(value: string | undefined): boolean {
  return value !== undefined && value !== "" && PLACEHOLDER_NAME.test(value);
}

/**
 * Free text with any sealed handle replaced by the plain redaction marker. A handle is bound to
 * one chat's vault: in a saved model, a workspace file or an exported spec it means nothing and
 * breaks every later call, so it is never written.
 */
export function scrubPlaceholders(text: string): string {
  return text.replace(/graft-sealed:[a-z0-9]{12}/g, "<redacted>");
}

/** One copy of a value recorded twice by early and late capture (`"web, web"` → `"web"`). */
export function undoubled(value: string): string {
  const parts = value.split(", ");
  return parts.length > 1 && parts.every((part) => part === parts[0]) ? (parts[0] ?? value) : value;
}
