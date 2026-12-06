// A file fetched inside the live tab is checked before it is written: a WAF's 200 text/html page
// saved as report.pdf is worse than a clean failure. The content type is only a hint; the first
// bytes decide. Pacing is per host and per session, so a burst of exports cannot trip the same
// limiter twice.

export type FileKind =
  "pdf" | "zip" | "json" | "html" | "png" | "jpeg" | "gif" | "text" | "binary" | "empty";

export type DownloadExpect = "pdf" | "json" | "zip" | "png" | "jpeg" | "binary" | "text";

export interface DownloadCheck {
  ok: boolean;
  kind: FileKind;
  expect?: DownloadExpect;
  reason?: string;
}

/** Bytes as a binary (latin1) head: enough for magic numbers, never the whole file. */
export function bytesHead(bytes: Uint8Array, size = 4096): string {
  let text = "";
  const end = Math.min(bytes.byteLength, size);
  for (let index = 0; index < end; index += 1) text += String.fromCharCode(bytes[index] as number);
  return text;
}

/** The first bytes of a base64 payload as binary text, without decoding the whole body. */
export function base64Head(value: string, bytes = 16): string {
  const clean = value.replace(/[\r\n\s]/g, "").slice(0, Math.ceil(bytes / 3) * 4);
  try {
    return typeof atob === "function" ? atob(clean).slice(0, bytes) : "";
  } catch {
    return "";
  }
}

/** What the first bytes say the file is, independent of what the site called it. */
export function sniffFileKind(head: string): FileKind {
  if (!head) return "empty";
  if (head.startsWith("%PDF-")) return "pdf";
  if (head.startsWith("PK\u0003\u0004") || head.startsWith("PK\u0005\u0006")) return "zip";
  if (head.startsWith("\u0089PNG")) return "png";
  if (head.startsWith("\u00ff\u00d8\u00ff")) return "jpeg";
  if (head.startsWith("GIF8")) return "gif";
  if (/^\s*<(!doctype|html|head|body|script|meta)/i.test(head)) return "html";
  if (/^\s*(\{|\[)/.test(head)) return "json";
  if (/^[\x09\x0a\x0d\x20-\x7e]*$/.test(head.slice(0, 512))) return "text";
  return "binary";
}

/** Whether a fetched body is the file the caller asked for. HTML where a file was expected is a block. */
export function checkDownloadContent(input: {
  expect?: DownloadExpect | undefined;
  contentType?: string | undefined;
  head?: string | undefined;
  bytes?: number | undefined;
  /** The status of the answer; an HTML error page at 4xx/5xx is not a WAF challenge. */
  status?: number | undefined;
}): DownloadCheck {
  const head = String(input.head ?? "");
  const kind: FileKind = sniffFileKind(head);
  const type = String(input.contentType ?? "").toLowerCase();
  const status = Number(input.status ?? 200);
  const expect = input.expect;
  if ((input.bytes ?? 0) === 0 || kind === "empty")
    return {
      ok: false,
      kind: "empty",
      ...(expect ? { expect } : {}),
      reason: "the response had no bytes",
    };
  if (kind === "html" && status >= 200 && status < 300)
    return {
      ok: false,
      kind,
      ...(expect ? { expect } : {}),
      reason: "the site answered an HTML page instead of a file, which is a soft block",
    };
  if (!expect) return { ok: true, kind };
  const matches =
    expect === "pdf"
      ? kind === "pdf"
      : expect === "zip"
        ? kind === "zip"
        : expect === "png"
          ? kind === "png"
          : expect === "jpeg"
            ? kind === "jpeg"
            : expect === "json"
              ? kind === "json" || type.includes("json")
              : expect === "binary"
                ? kind !== "html" && kind !== "text"
                : kind !== "html";
  if (!matches) {
    const wanted = expect === "binary" ? "bytes" : expect.toUpperCase();
    return {
      ok: false,
      kind,
      expect,
      reason: `expected ${wanted}, but the first bytes are ${kind}`,
    };
  }
  return { ok: true, kind, expect };
}

/** How long a call must wait before it may reach `host`; 0 when it is clear. */
export function pacingDelay(
  lastAt: number | undefined,
  now: number,
  minIntervalMs: number,
): number {
  if (!minIntervalMs || minIntervalMs <= 0 || lastAt === undefined) return 0;
  return Math.max(0, Math.min(lastAt + minIntervalMs - now, 3_600_000));
}

/** Per-host pacing for the calls this session makes, so repeated exports stay under a limit. */
export class HostPacer {
  private readonly last = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Waits out the host's minimum interval and reserves this call's slot. */
  take(host: string, minIntervalMs: number): number {
    const at = this.now();
    const wait = pacingDelay(this.last.get(host), at, minIntervalMs);
    this.last.set(host, at + wait);
    if (this.last.size > 500) this.last.delete(this.last.keys().next().value as string);
    return wait;
  }

  /** The last reserved slot for a host, for the next call's pacing. */
  lastAt(host: string): number | undefined {
    return this.last.get(host);
  }

  reset(): void {
    this.last.clear();
  }
}

/**
 * The two pure checks, evaluated into the browser-code sandbox. They are defined under their own
 * names (SNIFF/CHECK/PACING) so checkDownloadContent can call sniffFileKind unrenamed, then aliased.
 */
export const DOWNLOAD_CHECK_SOURCE = `
var sniffFileKind = ${sniffFileKind.toString()};
var checkDownloadContent = ${checkDownloadContent.toString()};
var pacingDelay = ${pacingDelay.toString()};
var __checkDownloadContent = checkDownloadContent;
var __pacingDelay = pacingDelay;
`;
