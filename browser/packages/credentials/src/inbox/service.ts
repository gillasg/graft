import { extractCode, extractVerifyLink, senderMatches } from "./codes.js";
import {
  INBOX_SERVICE,
  endpointsFor,
  isTier,
  readInboxes,
  senderList,
  senderListed,
  writeInboxes,
  type InboxPreset,
  type InboxRecord,
  type InboxTier,
} from "./config.js";
import { ImapClient, imapDate, imapQuote } from "./imap.js";
import { buildMessage, parseMessage, senderAddress, type ParsedMessage } from "./mime.js";
import { assertPermitted, type InboxAction } from "./permissions.js";
import { shieldMessage } from "./shield.js";
import { SmtpClient } from "./smtp.js";
import { isOAuthProvider, type FetchLike, type OAuthProvider, type OAuthTokens } from "./oauth.js";
import { freshAccessToken, sealOAuth, type InboxLogin } from "./oauth-secret.js";
import { KeychainUnavailable, type SecretStore } from "../keychain/index.js";
import type { Endpoint } from "./socket.js";

// The Agent Inbox: the user's own mailbox reached over IMAP and SMTP straight from this machine,
// with no Graft server between. Every action checks the inbox's permission tier first.

export interface InboxSummary {
  id: string;
  from: string;
  subject: string;
  date: string;
  preview: string;
  trusted: false;
}

export interface SendRequest {
  to: string[];
  subject: string;
  body: string;
}

const RECENT_MS = 5 * 60_000;
const POLL_MS = 3_000;
const MAX_LIST = 25;

export interface ConnectInput {
  address: string;
  password: string;
  preset: InboxPreset;
  username?: string;
  imap?: Partial<Endpoint>;
  smtp?: Partial<Endpoint>;
  tier?: InboxTier;
  allow?: string[];
  block?: string[];
}

export interface ConnectOAuthInput extends Omit<ConnectInput, "password"> {
  provider: OAuthProvider;
  clientId: string;
  clientSecret?: string;
  tokens: OAuthTokens;
  tokenEndpoint?: string;
}

type Authenticator = { login(user: string, password: string): Promise<void> } & {
  authenticateOAuth(user: string, token: string): Promise<void>;
};

async function authenticate(client: Authenticator, user: string, login: InboxLogin) {
  if (login.kind === "oauth") await client.authenticateOAuth(user, login.token);
  else await client.login(user, login.password);
}

export class AgentInbox {
  constructor(
    private readonly directory: string,
    private readonly store: SecretStore,
    private readonly options: { pollMs?: number; fetch?: FetchLike } = {},
  ) {}

  list(): Promise<InboxRecord[]> {
    return readInboxes(this.directory);
  }

  /** Tests the login (IMAP, and SMTP too for Full permissions), then seals the password. */
  async connect(input: ConnectInput): Promise<InboxRecord> {
    if (!input.password) throw new Error("INVALID_LOGIN: the App Password is missing");
    const record = await this.#newRecord(input);
    await this.#probe(record, { kind: "password", password: input.password });
    return this.#keep(record, input.password);
  }

  /** OAuth 2.0: tests the fresh access token like `connect`, then seals the tokens. */
  async connectOAuth(input: ConnectOAuthInput): Promise<InboxRecord> {
    if (!isOAuthProvider(input.provider)) throw new Error("INVALID_OAUTH_PROVIDER");
    if (!input.clientId?.trim()) throw new Error("INVALID_LOGIN: the OAuth client ID is missing");
    if (!input.tokens?.accessToken) throw new Error("INVALID_LOGIN: no OAuth access token");
    const record = await this.#newRecord(input);
    record.auth = {
      type: "oauth",
      provider: input.provider,
      clientId: input.clientId.trim(),
      ...(input.tokenEndpoint ? { tokenEndpoint: input.tokenEndpoint } : {}),
    };
    await this.#probe(record, { kind: "oauth", token: input.tokens.accessToken });
    return this.#keep(record, sealOAuth(input.tokens, input.clientSecret));
  }

  async #newRecord(input: Omit<ConnectInput, "password">): Promise<InboxRecord> {
    const address = input.address.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error("INVALID_ADDRESS");
    const status = await this.store.status();
    if (!status.available) throw new KeychainUnavailable(status.detail);
    const endpoints = endpointsFor(input.preset, input);
    return {
      address,
      preset: input.preset,
      ...(input.username?.trim() ? { username: input.username.trim() } : {}),
      ...endpoints,
      tier: isTier(input.tier) ? input.tier : "otp_verification",
      allow: senderList(input.allow),
      block: senderList(input.block),
      connectedAt: new Date().toISOString(),
    };
  }

  async #keep(record: InboxRecord, secret: string): Promise<InboxRecord> {
    await this.store.set({ service: INBOX_SERVICE, account: record.address }, secret);
    record.lastCheck = { ok: true, at: new Date().toISOString() };
    await this.#save(record);
    return record;
  }

  async test(address?: string): Promise<InboxRecord> {
    const record = await this.#record(address);
    let check: InboxRecord["lastCheck"];
    try {
      await this.#probe(record, await this.#login(record));
      check = { ok: true, at: new Date().toISOString() };
    } catch (error) {
      check = { ok: false, at: new Date().toISOString(), detail: reason(error) };
    }
    const updated = { ...record, lastCheck: check };
    await this.#save(updated);
    return updated;
  }

  async configure(
    address: string,
    change: { tier?: unknown; allow?: unknown[]; block?: unknown[] },
  ): Promise<InboxRecord> {
    const record = await this.#record(address);
    const updated: InboxRecord = {
      ...record,
      ...(isTier(change.tier) ? { tier: change.tier } : {}),
      ...(change.allow ? { allow: senderList(change.allow) } : {}),
      ...(change.block ? { block: senderList(change.block) } : {}),
    };
    await this.#save(updated);
    return updated;
  }

  async disconnect(address: string): Promise<boolean> {
    const inboxes = await readInboxes(this.directory);
    const wanted = address.trim().toLowerCase();
    await this.store.delete({ service: INBOX_SERVICE, account: wanted });
    const kept = inboxes.filter((item) => item.address !== wanted);
    await writeInboxes(this.directory, kept);
    return kept.length !== inboxes.length;
  }

  /** Tier 1: the newest one-time code a sender on `host` mailed within the last few minutes. */
  async waitCode(request: {
    host: string;
    since?: number;
    waitMs?: number;
    inbox?: string;
  }): Promise<{ code: string; inbox: string } | undefined> {
    const found = await this.#waitFor("wait_code", request, (message) =>
      extractCode(`${message.subject}\n${message.text || message.html}`),
    );
    return found ? { code: found.value, inbox: found.inbox } : undefined;
  }

  /** Tier 1: the newest verification link on `host`'s own domain from a sender on that domain. */
  async waitLink(request: {
    host: string;
    since?: number;
    waitMs?: number;
    inbox?: string;
  }): Promise<{ url: string; inbox: string } | undefined> {
    const found = await this.#waitFor("wait_link", request, (message) =>
      extractVerifyLink(message.text, message.html, request.host),
    );
    return found ? { url: found.value, inbox: found.inbox } : undefined;
  }

  async search(
    request: { query?: string; from?: string; limit?: number; days?: number; inbox?: string },
    action: InboxAction = "search",
  ): Promise<InboxSummary[]> {
    const record = await this.#allowed(action, request.inbox);
    const days = Math.min(Math.max(Number(request.days) || 14, 1), 365);
    const criteria = [`SINCE ${imapDate(Date.now() - days * 86_400_000)}`];
    if (request.from) criteria.push(`FROM ${imapQuote(request.from)}`);
    if (request.query) criteria.push(`TEXT ${imapQuote(request.query)}`);
    const limit = Math.min(Math.max(Number(request.limit) || 10, 1), MAX_LIST);
    return this.#session(record, async (imap) => {
      const uids = (await imap.search(criteria.join(" "))).slice(-limit * 2);
      const messages = await this.#fetchFiltered(imap, record, uids);
      return messages.slice(-limit).reverse().map(summarize);
    });
  }

  listMessages(request: { limit?: number; inbox?: string }): Promise<InboxSummary[]> {
    return this.search({ ...request, days: 7 }, "list");
  }

  async read(request: {
    id: string;
    inbox?: string;
  }): Promise<ReturnType<typeof shieldMessage> & { id: string; date: string }> {
    const record = await this.#allowed("read", request.inbox);
    const uid = Number(request.id);
    if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error("INVALID_MESSAGE_ID");
    return this.#session(record, async (imap) => {
      const [message] = await this.#fetchFiltered(imap, record, [uid]);
      if (!message)
        throw new Error("MESSAGE_NOT_FOUND: no such message, or its sender is filtered");
      return {
        id: String(uid),
        date: new Date(message.date).toISOString(),
        ...shieldMessage(message),
      };
    });
  }

  /** Read & draft: new messages since the last call with this key (the first call sets the mark). */
  async watch(request: { key: string; inbox?: string }): Promise<InboxSummary[]> {
    const record = await this.#allowed("watch", request.inbox);
    const key = request.key.slice(0, 80) || "default";
    return this.#session(record, async (imap) => {
      const uids = await imap.search(`SINCE ${imapDate(Date.now() - 7 * 86_400_000)}`);
      const last = record.watches?.[key];
      const newest = Math.max(0, ...uids);
      await this.#save({
        ...record,
        watches: { ...record.watches, [key]: Math.max(newest, last ?? 0) },
      });
      if (last === undefined) return [];
      const fresh = uids.filter((uid) => uid > last).slice(-MAX_LIST);
      return (await this.#fetchFiltered(imap, record, fresh)).reverse().map(summarize);
    });
  }

  async draft(
    request: SendRequest & { inbox?: string },
  ): Promise<{ drafted: true; folder: string }> {
    const record = await this.#allowed("draft", request.inbox);
    const message = buildMessage({ from: record.address, ...cleanSend(request) });
    return this.#session(record, async (imap) => {
      const folder = await imap.draftsFolder();
      await imap.append(folder, message);
      return { drafted: true as const, folder };
    });
  }

  /**
   * Full permissions: send over SMTP. `confirmed` is only ever set by the engine or a command
   * line after the user approved this exact message; without it nothing is sent.
   */
  async send(
    request: SendRequest & { inbox?: string },
    confirmed: boolean,
  ): Promise<{ sent: true; to: string[] }> {
    const record = await this.#allowed("send", request.inbox);
    if (!confirmed)
      throw new Error(
        "CONFIRMATION_REQUIRED: sending email is irreversible and needs the user's go-ahead",
      );
    const clean = cleanSend(request);
    const message = buildMessage({ from: record.address, ...clean });
    const smtp = await SmtpClient.connect(record.smtp);
    try {
      await authenticate(smtp, record.username ?? record.address, await this.#login(record));
      await smtp.sendMail(record.address, clean.to, message);
    } finally {
      await smtp.quit();
    }
    return { sent: true, to: clean.to };
  }

  /** The inbox to use and that it allows `action`: a refusal names the tier and how to change it. */
  async #allowed(action: InboxAction, address?: string): Promise<InboxRecord> {
    const record = await this.#record(address);
    assertPermitted(record.tier, action);
    return record;
  }

  async #record(address?: string): Promise<InboxRecord> {
    const inboxes = await readInboxes(this.directory);
    const wanted = address?.trim().toLowerCase();
    const record = wanted ? inboxes.find((item) => item.address === wanted) : inboxes[0];
    if (!record) throw new Error("NO_INBOX: no Agent Inbox is connected (Manage → Sign-in)");
    return record;
  }

  /** The App Password, or a fresh OAuth access token (refreshed and re-sealed when due). */
  async #login(record: InboxRecord): Promise<InboxLogin> {
    const item = { service: INBOX_SERVICE, account: record.address };
    const stored = await this.store.get(item);
    if (!stored) throw new Error("INBOX_PASSWORD_MISSING: connect the inbox again");
    if (record.auth?.type !== "oauth") return { kind: "password", password: stored };
    const persist = (value: string) => this.store.set(item, value);
    return {
      kind: "oauth",
      token: await freshAccessToken(record, stored, persist, this.options.fetch),
    };
  }

  async #save(record: InboxRecord): Promise<void> {
    const inboxes = (await readInboxes(this.directory)).filter(
      (item) => item.address !== record.address,
    );
    await writeInboxes(this.directory, [...inboxes, record]);
  }

  async #probe(record: InboxRecord, login: InboxLogin): Promise<void> {
    const imap = await ImapClient.connect(record.imap);
    try {
      await authenticate(imap, record.username ?? record.address, login);
      await imap.select("INBOX");
    } finally {
      await imap.logout();
    }
    if (record.tier !== "full") return;
    const smtp = await SmtpClient.connect(record.smtp);
    try {
      await authenticate(smtp, record.username ?? record.address, login);
    } finally {
      await smtp.quit();
    }
  }

  async #session<T>(record: InboxRecord, run: (imap: ImapClient) => Promise<T>): Promise<T> {
    const imap = await ImapClient.connect(record.imap);
    try {
      await authenticate(imap, record.username ?? record.address, await this.#login(record));
      await imap.select("INBOX");
      return await run(imap);
    } finally {
      await imap.logout();
    }
  }

  /** Messages that pass the inbox's own allow and block lists, oldest first. */
  async #fetchFiltered(
    imap: ImapClient,
    record: InboxRecord,
    uids: number[],
  ): Promise<(ParsedMessage & { uid: number })[]> {
    const fetched = await imap.fetch(uids);
    return fetched
      .map(({ uid, raw }) => ({ uid, ...parseMessage(raw) }))
      .filter((message) => passesSenders(record, senderAddress(message.from)))
      .sort((a, b) => a.uid - b.uid);
  }

  async #waitFor(
    action: "wait_code" | "wait_link",
    request: { host: string; since?: number; waitMs?: number; inbox?: string },
    pick: (message: ParsedMessage) => string | undefined,
  ): Promise<{ value: string; inbox: string } | undefined> {
    const record = await this.#allowed(action, request.inbox);
    const host = request.host.toLowerCase().replace(/^www\./, "");
    // Never older than the window, whatever the caller asks: only a message sent just now counts.
    const since = Math.max(request.since ?? 0, Date.now() - RECENT_MS);
    const deadline = Date.now() + Math.min(Math.max(request.waitMs ?? 60_000, 0), 300_000);
    return this.#session(record, async (imap) => {
      for (;;) {
        const value = await this.#newest(imap, record, host, since, pick);
        if (value) return { value, inbox: record.address };
        if (Date.now() >= deadline) return undefined;
        await new Promise((resolve) => setTimeout(resolve, this.options.pollMs ?? POLL_MS));
        await imap.command("NOOP");
      }
    });
  }

  async #newest(
    imap: ImapClient,
    record: InboxRecord,
    host: string,
    since: number,
    pick: (message: ParsedMessage) => string | undefined,
  ): Promise<string | undefined> {
    const uids = (await imap.search(`SINCE ${imapDate(since - 86_400_000)}`)).slice(-10);
    const messages = (await imap.fetch(uids)).map(({ uid, raw }) => ({
      uid,
      ...parseMessage(raw),
    }));
    const fresh = messages
      .filter((message) => message.date >= since - 60_000 && message.date <= Date.now() + 120_000)
      .filter((message) => senderMatches(senderAddress(message.from), host))
      .filter((message) => !senderListed(senderAddress(message.from), record.block))
      .sort((a, b) => b.date - a.date);
    for (const message of fresh) {
      const value = pick(message);
      if (value) return value;
    }
    return undefined;
  }
}

function passesSenders(record: InboxRecord, address: string): boolean {
  if (senderListed(address, record.block)) return false;
  return record.allow.length === 0 || senderListed(address, record.allow);
}

function summarize(message: ParsedMessage & { uid: number }): InboxSummary {
  const shielded = shieldMessage(message, 240);
  const preview = shielded.text
    .replace(/<\/?untrusted-email>/g, "")
    .trim()
    .slice(0, 240);
  return {
    id: String(message.uid),
    from: shielded.from,
    subject: shielded.subject,
    date: new Date(message.date).toISOString(),
    preview,
    trusted: false,
  };
}

function cleanSend(request: SendRequest): SendRequest {
  const to = (Array.isArray(request.to) ? request.to : [request.to])
    .map((item) => String(item).trim())
    .filter(Boolean);
  if (!to.length || to.length > 20) throw new Error("INVALID_RECIPIENTS: 1 to 20 addresses");
  return {
    to,
    subject: String(request.subject ?? "").slice(0, 300),
    body: String(request.body ?? "").slice(0, 100_000),
  };
}

function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}
