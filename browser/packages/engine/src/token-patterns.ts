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
