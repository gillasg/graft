import { MailSocket, type Endpoint } from "./socket.js";

// A small IMAP4rev1 client: log in, pick a folder, search, fetch whole messages and append a
// draft. Only what the Agent Inbox needs, over one TLS connection, with no dependency.

export interface ImapResponse {
  /** Untagged lines, each with the literal bytes that came inside it. */
  untagged: { text: string; literals: Buffer[] }[];
  status: "OK" | "NO" | "BAD";
  detail: string;
}

export interface FetchedMessage {
  uid: number;
  raw: Buffer;
}

export class ImapError extends Error {}

/** An IMAP quoted string; CR, LF and NUL can never be quoted, so they are refused. */
export function imapQuote(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new ImapError("INVALID_ARGUMENT");
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

/** The SASL XOAUTH2 initial response for `user` and an OAuth access token. */
export function xoauth2Token(user: string, accessToken: string): string {
  if (/[\r\n\0\x01]/.test(user + accessToken)) throw new ImapError("INVALID_ARGUMENT");
  return Buffer.from(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`, "utf8").toString(
    "base64",
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** IMAP's SEARCH date: whole days, so callers filter the exact time from each message. */
export function imapDate(at: number): string {
  const date = new Date(at);
  return `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

export class ImapClient {
  #tag = 0;
  private constructor(private readonly socket: MailSocket) {}

  static async connect(endpoint: Endpoint): Promise<ImapClient> {
    const socket = await MailSocket.open(endpoint);
    const client = new ImapClient(socket);
    const greeting = await socket.line();
    if (!/^\* (OK|PREAUTH)/i.test(greeting)) throw new ImapError("IMAP_GREETING_FAILED");
    if (endpoint.security === "starttls") {
      await client.expect("STARTTLS");
      await socket.upgrade(endpoint.host);
    }
    return client;
  }

  async login(user: string, password: string): Promise<void> {
    const answer = await this.command(`LOGIN ${imapQuote(user)} ${imapQuote(password)}`);
    // The server's words only: a login line is never echoed back.
    if (answer.status !== "OK")
      throw new ImapError("IMAP_LOGIN_FAILED: " + answer.detail.slice(0, 120));
  }

  /** OAuth 2.0 (XOAUTH2): the access token travels once, base64, and is never echoed back. */
  async authenticateOAuth(user: string, accessToken: string): Promise<void> {
    const tag = this.#next();
    this.socket.write(`${tag} AUTHENTICATE XOAUTH2 ${xoauth2Token(user, accessToken)}\r\n`);
    let line = await this.socket.line();
    // A failed token gets a `+ <error JSON>` challenge; an empty line ends it with a tagged NO.
    while (line.startsWith("+")) {
      this.socket.write("\r\n");
      line = await this.socket.line();
    }
    while (!line.startsWith(tag + " ")) line = await this.socket.line();
    const [, status = "BAD", detail = ""] = line.match(/^\S+ (OK|NO|BAD)\s?(.*)$/i) ?? [];
    if (status.toUpperCase() !== "OK")
      throw new ImapError("IMAP_LOGIN_FAILED: " + detail.slice(0, 120));
  }

  async select(folder: string): Promise<void> {
    await this.expect(`SELECT ${imapQuote(folder)}`);
  }

  async search(criteria: string): Promise<number[]> {
    const answer = await this.expect(`UID SEARCH ${criteria}`);
    const line = answer.untagged.find((item) => /^\* SEARCH/i.test(item.text));
    return (
      line?.text
        .replace(/^\* SEARCH/i, "")
        .trim()
        .split(/\s+/) ?? []
    )
      .map(Number)
      .filter((uid) => Number.isSafeInteger(uid) && uid > 0);
  }

  async fetch(uids: readonly number[], maxBytes = 262_144): Promise<FetchedMessage[]> {
    if (!uids.length) return [];
    const answer = await this.expect(
      `UID FETCH ${uids.join(",")} (UID BODY.PEEK[]<0.${maxBytes}>)`,
    );
    const out: FetchedMessage[] = [];
    for (const item of answer.untagged) {
      const uid = Number(item.text.match(/\bUID (\d+)/i)?.[1]);
      const raw = item.literals[0];
      if (raw && Number.isSafeInteger(uid)) out.push({ uid, raw });
    }
    return out;
  }

  /** The folder marked \Drafts, else one named Drafts. */
  async draftsFolder(): Promise<string> {
    const answer = await this.expect('LIST "" "*"');
    for (const { text } of answer.untagged) {
      if (!/\\Drafts\b/i.test(text)) continue;
      const name = text.match(/"((?:[^"\\]|\\.)*)"\s*$/)?.[1] ?? text.split(" ").at(-1);
      if (name) return name.replace(/\\(.)/g, "$1");
    }
    return "Drafts";
  }

  async append(folder: string, message: Buffer, flags = "(\\Draft \\Seen)"): Promise<void> {
    const tag = this.#next();
    this.socket.write(`${tag} APPEND ${imapQuote(folder)} ${flags} {${message.length}}\r\n`);
    const go = await this.socket.line();
    if (!go.startsWith("+")) throw new ImapError("IMAP_APPEND_REFUSED");
    this.socket.write(Buffer.concat([message, Buffer.from("\r\n")]));
    const answer = await this.#collect(tag);
    if (answer.status !== "OK")
      throw new ImapError("IMAP_APPEND_FAILED: " + answer.detail.slice(0, 120));
  }

  async logout(): Promise<void> {
    await this.command("LOGOUT").catch(() => undefined);
    this.socket.close();
  }

  close(): void {
    this.socket.close();
  }

  async expect(command: string): Promise<ImapResponse> {
    const answer = await this.command(command);
    if (answer.status !== "OK")
      throw new ImapError(`IMAP_${command.split(" ")[0]}_FAILED: ${answer.detail.slice(0, 120)}`);
    return answer;
  }

  async command(command: string): Promise<ImapResponse> {
    const tag = this.#next();
    this.socket.write(`${tag} ${command}\r\n`);
    return this.#collect(tag);
  }

  #next(): string {
    this.#tag += 1;
    return "G" + this.#tag;
  }

  async #collect(tag: string): Promise<ImapResponse> {
    const untagged: ImapResponse["untagged"] = [];
    for (;;) {
      const { text, literals } = await this.#logicalLine();
      if (text.startsWith(tag + " ")) {
        const [, status = "BAD", detail = ""] = text.match(/^\S+ (OK|NO|BAD)\s?(.*)$/i) ?? [];
        return { untagged, status: status.toUpperCase() as ImapResponse["status"], detail };
      }
      if (text.startsWith("*")) untagged.push({ text, literals });
    }
  }

  /** One response line with every `{n}` literal inside it read in full. */
  async #logicalLine(): Promise<{ text: string; literals: Buffer[] }> {
    let text = await this.socket.line();
    const literals: Buffer[] = [];
    for (let size = literalSize(text); size !== undefined; size = literalSize(text)) {
      literals.push(await this.socket.bytes(size));
      text += "\u0000" + (await this.socket.line());
    }
    return { text, literals };
  }
}

function literalSize(line: string): number | undefined {
  const match = line.match(/\{(\d+)\}$/);
  return match ? Number(match[1]) : undefined;
}
