import type { IncomingMessage } from "node:http";

// One lock for every HTTP server the daemon opens on this machine. Each server already binds to
// 127.0.0.1 and asks for its own token; this adds the checks a hostile web page could otherwise
// slip past: a Host name other than this machine (DNS rebinding), a request the browser marks as
// coming from another site, and a mutating request that is not JSON (a plain HTML form post
// needs no CORS preflight, so it must never be accepted).

const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface LoopbackRefusal {
  status: number;
  error: string;
}

/** The Host values a server on `port` answers to. */
export function loopbackHosts(port: number): Set<string> {
  return new Set(LOOPBACK_NAMES.map((name) => `${name}:${port}`));
}

/** Why a request must be refused, or undefined when it may go on to the token check. */
export function loopbackRefusal(
  request: Pick<IncomingMessage, "headers" | "method">,
  hosts: ReadonlySet<string>,
  options: { allowBody?: (contentType: string) => boolean } = {},
): LoopbackRefusal | undefined {
  const host = String(request.headers.host ?? "").toLowerCase();
  if (!hosts.has(host))
    return { status: 421, error: "wrong host: open it at 127.0.0.1 or localhost" };
  const site = request.headers["sec-fetch-site"];
  const origin = request.headers.origin ?? "";
  // Extension pages are "cross-site" to a loopback server; their Origin is checked by the server.
  if (site === "cross-site" && !origin.startsWith("chrome-extension://"))
    return { status: 403, error: "cross-site request refused" };
  if (MUTATING.has(String(request.method ?? "").toUpperCase()) && !jsonBody(request, options))
    return { status: 415, error: "send application/json" };
  return undefined;
}

function jsonBody(
  request: Pick<IncomingMessage, "headers">,
  options: { allowBody?: (contentType: string) => boolean },
): boolean {
  const type = String(request.headers["content-type"] ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (!type) return true;
  return options.allowBody ? options.allowBody(type) : type === "application/json";
}
