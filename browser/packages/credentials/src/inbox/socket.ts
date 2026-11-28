import { connect as plainConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

// One mail-server connection over TLS, read line by line with byte-exact literals (IMAP sends a
// message as `{1234}` and then exactly that many bytes). Plain text is refused except to this
// machine's loopback address, which is only ever a local test server or a local bridge.

export type MailSecurity = "tls" | "starttls" | "plain";

export interface Endpoint {
  host: string;
  port: number;
  security: MailSecurity;
}

const TIMEOUT_MS = 30_000;

export function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export class MailSocket {
  #socket: Socket | TLSSocket;
  #buffer = Buffer.alloc(0);
  #waiters: (() => void)[] = [];
  #error: Error | undefined;
  #closed = false;

  private constructor(socket: Socket | TLSSocket) {
    this.#socket = socket;
    this.#attach(socket);
  }

  static async open(endpoint: Endpoint): Promise<MailSocket> {
    if (endpoint.security === "plain" && !isLoopback(endpoint.host))
      throw new Error("INSECURE_MAIL_SERVER: plain text is only allowed to this machine");
    const socket =
      endpoint.security === "tls"
        ? tlsConnect({
            host: endpoint.host,
            port: endpoint.port,
            servername: serverName(endpoint.host),
          })
        : plainConnect({ host: endpoint.host, port: endpoint.port });
    await ready(socket, endpoint.security === "tls" ? "secureConnect" : "connect");
    return new MailSocket(socket);
  }

  /** STARTTLS: the same connection, now encrypted and checked against the server's name. */
  async upgrade(host: string): Promise<void> {
    const plain = this.#socket;
    plain.removeAllListeners("data");
    const secure = tlsConnect({ socket: plain, servername: serverName(host) });
    await ready(secure, "secureConnect");
    this.#socket = secure;
    this.#buffer = Buffer.alloc(0);
    this.#attach(secure);
  }

  write(text: string | Buffer): void {
    this.#socket.write(text);
  }

  /** The next line without its CRLF. */
  async line(): Promise<string> {
    for (;;) {
      const end = this.#buffer.indexOf("\r\n");
      if (end >= 0) {
        const text = this.#buffer.subarray(0, end).toString("utf8");
        this.#buffer = this.#buffer.subarray(end + 2);
        return text;
      }
      await this.#more();
    }
  }

  /** Exactly `size` bytes. */
  async bytes(size: number): Promise<Buffer> {
    while (this.#buffer.length < size) await this.#more();
    const out = this.#buffer.subarray(0, size);
    this.#buffer = this.#buffer.subarray(size);
    return Buffer.from(out);
  }

  close(): void {
    this.#closed = true;
    this.#socket.destroy();
  }

  #attach(socket: Socket | TLSSocket): void {
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("MAIL_TIMEOUT")));
    socket.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      this.#wake();
    });
    socket.on("error", (error) => {
      this.#error = error;
      this.#wake();
    });
    socket.on("close", () => {
      this.#closed = true;
      this.#wake();
    });
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  async #more(): Promise<void> {
    if (this.#error) throw this.#error;
    if (this.#closed) throw new Error("MAIL_CONNECTION_CLOSED");
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
    if (this.#error) throw this.#error;
  }
}

function serverName(host: string): string | undefined {
  return isIP(host) ? undefined : host;
}

function ready(socket: Socket | TLSSocket, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once(event, () => resolve());
    socket.once("error", reject);
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("MAIL_TIMEOUT")));
  });
}
