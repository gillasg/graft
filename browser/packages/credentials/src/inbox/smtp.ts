import { xoauth2Token } from "./imap.js";
import { MailSocket, type Endpoint } from "./socket.js";

// A small SMTP submission client: EHLO, STARTTLS when the port asks for it, AUTH PLAIN, one
// message. It is only ever reached through the inbox's send, which the engine pauses for the
// user's go-ahead first.

export class SmtpError extends Error {}

interface Reply {
  code: number;
  lines: string[];
}

export class SmtpClient {
  private constructor(private readonly socket: MailSocket) {}

  static async connect(endpoint: Endpoint, name = "localhost"): Promise<SmtpClient> {
    const socket = await MailSocket.open(endpoint);
    const client = new SmtpClient(socket);
    await client.#expect(220);
    await client.#ehlo(name);
    if (endpoint.security === "starttls") {
      await client.#send("STARTTLS", 220);
      await socket.upgrade(endpoint.host);
      await client.#ehlo(name);
    }
    return client;
  }

  async login(user: string, password: string): Promise<void> {
    const token = Buffer.from(`\0${user}\0${password}`, "utf8").toString("base64");
    const reply = await this.#command(`AUTH PLAIN ${token}`);
    if (reply.code !== 235) throw new SmtpError(`SMTP_LOGIN_FAILED: ${reply.code}`);
  }

  /** OAuth 2.0 (XOAUTH2). A `334` challenge carries the error; an empty line ends it. */
  async authenticateOAuth(user: string, accessToken: string): Promise<void> {
    let reply = await this.#command(`AUTH XOAUTH2 ${xoauth2Token(user, accessToken)}`);
    if (reply.code === 334) reply = await this.#command("");
    if (reply.code !== 235) throw new SmtpError(`SMTP_LOGIN_FAILED: ${reply.code}`);
  }

  async sendMail(from: string, to: readonly string[], message: Buffer): Promise<void> {
    await this.#send(`MAIL FROM:<${address(from)}>`, 250);
    for (const recipient of to) await this.#send(`RCPT TO:<${address(recipient)}>`, 250, 251);
    await this.#send("DATA", 354);
    this.socket.write(Buffer.concat([dotStuff(message), Buffer.from("\r\n.\r\n")]));
    await this.#expect(250);
  }

  async quit(): Promise<void> {
    await this.#command("QUIT").catch(() => undefined);
    this.socket.close();
  }

  close(): void {
    this.socket.close();
  }

  async #ehlo(name: string): Promise<void> {
    await this.#send(`EHLO ${name}`, 250);
  }

  async #send(line: string, ...ok: number[]): Promise<Reply> {
    const reply = await this.#command(line);
    if (!ok.includes(reply.code))
      throw new SmtpError(
        `SMTP_${line.split(/[ :]/)[0]}_FAILED: ${reply.code} ${reply.lines.at(-1) ?? ""}`.slice(
          0,
          160,
        ),
      );
    return reply;
  }

  async #command(line: string): Promise<Reply> {
    this.socket.write(line + "\r\n");
    return this.#reply();
  }

  async #expect(code: number): Promise<void> {
    const reply = await this.#reply();
    if (reply.code !== code) throw new SmtpError(`SMTP_UNEXPECTED: ${reply.code}`);
  }

  async #reply(): Promise<Reply> {
    const lines: string[] = [];
    for (;;) {
      const line = await this.socket.line();
      lines.push(line.slice(4));
      if (line[3] !== "-") return { code: Number(line.slice(0, 3)), lines };
    }
  }
}

/** A bare address, refused if it could break the SMTP command line. */
export function address(value: string): string {
  const bare = value.match(/<([^>]+)>/)?.[1] ?? value.trim();
  if (!/^[^\s<>@,;:"]+@[^\s<>@,;:"]+$/.test(bare)) throw new SmtpError("INVALID_ADDRESS");
  return bare;
}

/** A line starting with a dot gets one more, so it is never read as the end of the message. */
export function dotStuff(message: Buffer): Buffer {
  return Buffer.from(message.toString("utf8").replace(/(^|\r\n)\./g, "$1.."), "utf8");
}
