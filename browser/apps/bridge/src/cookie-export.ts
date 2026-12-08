import { isAbsolute } from "node:path";
import { writePrivate } from "./private-file.js";

type Json = Record<string, unknown>;
type RunCell = (request: Json, cookieExport: { domain: string }) => Promise<Json>;

/**
 * Writes one domain's cookies, values included, to a private file (mode 0600) and answers only
 * the count and path. The raw values stay inside the bridge: no client ever receives them, and
 * the run's progress events (which carry step results) are not forwarded.
 */
export async function exportCookiesToFile(request: Json, run: RunCell): Promise<Json> {
  const domain = typeof request.domain === "string" ? request.domain.trim() : "";
  const out = typeof request.out === "string" ? request.out : "";
  if (!/^\.?[a-z0-9.-]{1,253}$/i.test(domain))
    return { error: "INVALID_INPUT: cookies.exportFile needs a domain like example.com" };
  if (!isAbsolute(out))
    return { error: "INVALID_INPUT: cookies.exportFile needs an absolute out path" };
  const code = `(async () => browser.cookies.list({domain: ${JSON.stringify(domain)}, values: true}))()`;
  const reply = await run(
    { code, session: "browserkit-cookie-export", timeoutMs: 30000 },
    { domain },
  );
  if (typeof reply.error === "string") return { error: reply.error };
  const listed = reply.value as { cookies?: unknown[] } | undefined;
  if (!listed || !Array.isArray(listed.cookies))
    return { error: "COOKIE_EXPORT_FAILED: the browser did not return a cookie list" };
  try {
    const count = listed.cookies.length;
    writePrivate(out, JSON.stringify({ cookies: listed.cookies, count }, null, 2) + "\n");
  } catch (error) {
    return { error: `COOKIE_EXPORT_FAILED: ${(error as Error).message}` };
  }
  return { count: listed.cookies.length, path: out };
}
