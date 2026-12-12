// Secret token shapes (Hugging Face, OpenAI-style, GitHub, xAI) masked wherever they appear,
// even inside a plain text or textarea field: a token typed into a non-password input must
// never reach glance or step output. Pure and dependency-free so the realm (Node) program and
// the browser program can both use it, and so the page-side glance can inline it by source.

/** Replaces every listed token shape in the text with "[redacted]". */
export function maskTokenPatterns(text: string): string {
  return String(text ?? "")
    .replace(/\bhf_[A-Za-z0-9]{15,}\b/g, "[redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{15,}\b/g, "[redacted]")
    .replace(/\bghp_[A-Za-z0-9]{20,}\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\bxai-[A-Za-z0-9]{15,}\b/g, "[redacted]");
}

/**
 * maskTokenPatterns over every string in a value, keys included: the output-path guard for a
 * finished cell's return value, whose strings may hold a token a step answer never carried
 * (the cell printed or returned a field's raw value itself). Non-strings pass through.
 */
export function maskTokenPatternsInValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskTokenPatterns(value);
  if (!value || typeof value !== "object" || depth > 40) return value;
  if (Array.isArray(value)) return value.map((item) => maskTokenPatternsInValue(item, depth + 1));
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value))
    out[maskTokenPatterns(key)] = maskTokenPatternsInValue(item, depth + 1);
  return out;
}
