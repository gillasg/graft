import { randomUUID } from "node:crypto";

// Just enough MIME to read a message (headers, encoded words, multipart, base64 and
// quoted-printable) and to write a plain-text one. Header values that carry a line break are
// refused when writing, so a subject can never smuggle in another header or recipient.

export interface ParsedMessage {
  from: string;
  to: string;
  subject: string;
  date: number;
  messageId: string;
  text: string;
  html: string;
}

interface Part {
  headers: Map<string, string>;
  body: Buffer;
}

function splitPart(raw: Buffer): Part {
  const text = raw.toString("latin1");
  const match = /\r?\n\r?\n/.exec(text);
  const head = match ? text.slice(0, match.index) : text;
  const body = match ? raw.subarray(match.index + match[0].length) : Buffer.alloc(0);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return { headers, body };
}

function charsetDecode(bytes: Buffer, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.toLowerCase().replace(/^"|"$/g, "")).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

export function decodeQuotedPrintable(text: string): Buffer {
  const soft = text.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let index = 0; index < soft.length; index++) {
    const hex = soft[index] === "=" ? soft.slice(index + 1, index + 3) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      index += 2;
    } else bytes.push(soft.charCodeAt(index) & 0xff);
  }
  return Buffer.from(bytes);
}

/** RFC 2047 encoded words in a header (`=?utf-8?B?...?=`). */
export function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (_, charset: string, kind: string, data: string) => {
        const bytes =
          kind.toUpperCase() === "B"
            ? Buffer.from(data, "base64")
            : decodeQuotedPrintable(data.replace(/_/g, " "));
        return charsetDecode(bytes, charset);
      },
    );
}

function param(header: string, name: string): string | undefined {
  const match = header.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, "i"));
  return match ? (match[2] ?? match[1]) : undefined;
}

function decodeBody(part: Part): string {
  const encoding = (part.headers.get("content-transfer-encoding") ?? "").toLowerCase();
  const raw = part.body.toString("latin1");
  const bytes =
    encoding === "base64"
      ? Buffer.from(raw.replace(/\s+/g, ""), "base64")
      : encoding === "quoted-printable"
        ? decodeQuotedPrintable(raw)
        : part.body;
  return charsetDecode(bytes, param(part.headers.get("content-type") ?? "", "charset"));
}

function collect(part: Part, out: { text: string; html: string }, depth = 0): void {
  const contentType = part.headers.get("content-type") ?? "text/plain";
  const type = contentType.toLowerCase();
  const boundary = param(contentType, "boundary");
  if (type.startsWith("multipart/") && boundary && depth < 8) {
    for (const child of childParts(part, boundary)) collect(child, out, depth + 1);
    return;
  }
  if (/attachment/i.test(part.headers.get("content-disposition") ?? "")) return;
  takeText(part, type, out);
}

function takeText(part: Part, type: string, out: { text: string; html: string }): void {
  if (type.startsWith("text/html") && !out.html) out.html = decodeBody(part);
  else if (type.startsWith("text/plain") && !out.text) out.text = decodeBody(part);
}

function childParts(part: Part, boundary: string): Part[] {
  const children: Part[] = [];
  for (const piece of part.body
    .toString("latin1")
    .split("--" + boundary)
    .slice(1)) {
    if (piece.startsWith("--")) break;
    children.push(splitPart(Buffer.from(piece.replace(/^\r?\n/, ""), "latin1")));
  }
  return children;
}

export function parseMessage(raw: Buffer): ParsedMessage {
  const root = splitPart(raw);
  const header = (name: string) => decodeWords(root.headers.get(name) ?? "");
  const out = { text: "", html: "" };
  collect(root, out);
  const date = Date.parse(root.headers.get("date") ?? "");
  return {
    from: header("from"),
    to: header("to"),
    subject: header("subject"),
    date: Number.isFinite(date) ? date : 0,
    messageId: root.headers.get("message-id") ?? "",
    text: out.text,
    html: out.html,
  };
}

/** The bare, lower-case address in a From line. */
export function senderAddress(from: string): string {
  return (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
}

export interface OutgoingMessage {
  from: string;
  to: readonly string[];
  subject: string;
  body: string;
  inReplyTo?: string;
}

function safeHeader(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("INVALID_HEADER: a line break is not allowed");
  return value;
}

function encodeWord(value: string): string {
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

export function buildMessage(message: OutgoingMessage, at = new Date()): Buffer {
  const domain = message.from.split("@")[1]?.replace(/>.*/, "") || "localhost";
  const body = Buffer.from(message.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  const lines = [
    `From: ${safeHeader(message.from)}`,
    `To: ${message.to.map(safeHeader).join(", ")}`,
    `Subject: ${encodeWord(safeHeader(message.subject))}`,
    `Date: ${at.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    ...(message.inReplyTo ? [`In-Reply-To: ${safeHeader(message.inReplyTo)}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...(body.match(/.{1,76}/g) ?? []),
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8");
}
