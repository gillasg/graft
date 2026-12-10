// Generalized isolated account contexts: an ephemeral Chromium browser context (CDP
// Target.createBrowserContext) inside the user's existing Chrome, with its own cookie jar and
// storage, fully separate from the main profile. Nothing here touches the main profile's cookies
// or creates a Chrome profile on disk: a context is a runtime partition that Chrome discards when
// disposed. The tab created inside a context is an ordinary tab afterwards, so every normal Graft
// action, network capture and in-page fetch runs in it with the context's cookies.
//
// Public surface (browser code): browser.isolatedContexts.create({name?, openUrl?, account?,
// site?, jarText?, jarFormat? | cookies?}), .load(name, {...}), .dispose(name) and .list().
// Cookies come from a named saved account jar (the browser.accounts store), from imported text in
// standard JSON or Netscape cookie-file format, or not at all. Results carry metadata only (names,
// ids, counts, times): never a cookie value.
//
// The lifecycle class takes its CDP and jar-store calls as injected deps, like AccountJars, so the
// whole lifecycle (creation order, cookie mapping, rollback, teardown order, main-profile
// isolation) is unit-testable with a mocked CDP. The chrome wiring at the bottom is the only part
// that talks to the real browser. Its browser-level Target.* calls (create/dispose context,
// create target in context) go over a true browser-level CDP WebSocket session held by the
// bridge: Chrome refuses them on every extension session, and no in-browser context may open
// that socket, so the extension delegates instead of sending them from a tab session.

import {
  accountName,
  jarOrigin,
  STORAGE_KEY as ACCOUNT_JARS_STORAGE_KEY,
  type AccountStoreData,
  type JarCookie,
} from "./native-browser-accounts.js";

/** One cookie as imported or read from a jar, before it becomes a CDP Network.Cookie. */
export interface IsolatedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  hostOnly: boolean;
  sameSite?: string;
  /** Epoch seconds; undefined for a session cookie. */
  expires?: number;
}

/** A cookie in the exact shape CDP Network.setCookies accepts. */
export interface CdpCookie {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  expires?: number;
}

export interface CookieImportResult {
  cookies: IsolatedCookie[];
  expiredSkipped: number;
  malformedSkipped: number;
}

/** What a create/load may draw cookies from: a named saved jar, imported text, or neither. */
export interface IsolatedCookieSource {
  account?: string;
  site?: string;
  jarText?: string;
  jarFormat?: "json" | "netscape";
}

export interface IsolatedContextSummary {
  context: string;
  browserContextId: string;
  targetId: string;
  url: string;
  cookiesLoaded: number;
  createdAt: string;
  account?: string;
  origin?: string;
}

interface ContextRecord extends IsolatedContextSummary {
  createdMs: number;
}

/**
 * The browser calls a context needs. There is deliberately no main-profile cookie call here:
 * cookies are only ever set on a target inside the new context (Network.setCookies on that
 * target's session), so the main jar cannot be mutated through this surface.
 */
export interface IsolatedContextDeps {
  createBrowserContext(): Promise<string>;
  disposeBrowserContext(browserContextId: string): Promise<void>;
  createTarget(browserContextId: string, url: string): Promise<string>;
  closeTarget(targetId: string): Promise<void>;
  setCookies(targetId: string, browserContextId: string, cookies: CdpCookie[]): Promise<void>;
  navigateTarget?(targetId: string, url: string): Promise<void>;
  readJar(origin: string, account: string): Promise<JarCookie[] | undefined>;
  now?(): number;
  id?(): string;
}

export interface CreateIsolatedInput extends IsolatedCookieSource {
  name?: string;
  url?: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_IMPORTED = 5000;

export function isolatedContextName(value: unknown): string {
  const name = String(value ?? "");
  if (!NAME.test(name))
    throw new Error("ISOCTX_NAME: a context name is 1-64 letters, digits, '.', '_' or '-'");
  return name;
}

/** The cookies Network.setCookies takes for these; sameSite maps to CDP's vocabulary. */
export function toCdpCookies(cookies: IsolatedCookie[]): CdpCookie[] {
  return cookies.map((cookie) => {
    const sameSite = cdpSameSite(cookie.sameSite);
    return {
      name: cookie.name,
      value: cookie.value,
      // A host-only cookie carries no domain, so it stays off the site's subdomains; the URL
      // is what tells CDP the exact host it belongs to.
      ...(cookie.hostOnly
        ? { url: cookieUrl(cookie.domain, cookie.path, cookie.secure) }
        : { domain: cookie.domain }),
      path: cookie.path || "/",
      ...(cookie.secure ? { secure: true } : {}),
      ...(cookie.httpOnly ? { httpOnly: true } : {}),
      ...(sameSite ? { sameSite } : {}),
      ...(cookie.expires === undefined ? {} : { expires: cookie.expires }),
    };
  });
}

function cookieUrl(domain: string, path: string, secure: boolean): string {
  const host = domain.replace(/^\./, "");
  const scheme =
    secure || !["localhost", "127.0.0.1", "[::1]"].includes(host.toLowerCase()) ? "https" : "http";
  return `${scheme}://${host}${path.startsWith("/") ? path : `/${path}`}`;
}

function cdpSameSite(value: string | undefined): CdpCookie["sameSite"] | undefined {
  switch ((value ?? "").toLowerCase()) {
    case "strict":
      return "Strict";
    case "lax":
      return "Lax";
    case "none":
    case "no_restriction":
      return "None";
    default:
      return undefined;
  }
}

/** Imported text in JSON or Netscape format; the format is sniffed when not named. */
export function parseCookieJarText(
  text: string,
  format: "json" | "netscape" | undefined,
  nowSec: number,
): CookieImportResult {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("ISOCTX_COOKIE_IMPORT: the cookie text is empty");
  const kind = format ?? (trimmed.startsWith("[") || trimmed.startsWith("{") ? "json" : "netscape");
  if (kind === "json") {
    let value: unknown;
    try {
      value = JSON.parse(trimmed) as unknown;
    } catch (error) {
      throw new Error(
        `ISOCTX_COOKIE_IMPORT: not valid JSON (${String((error as Error)?.message ?? error)})`,
      );
    }
    return finalizeCookies(jsonEntries(value), nowSec);
  }
  return finalizeCookies(netscapeEntries(trimmed), nowSec);
}

/** Standard JSON cookie exports: a bare array, a {cookies: [...]} wrapper, or one cookie object. */
function jsonEntries(value: unknown): { entries: unknown[]; malformed: number } {
  if (Array.isArray(value)) return { entries: value, malformed: 0 };
  if (isRecord(value) && Array.isArray(value.cookies))
    return { entries: value.cookies, malformed: 0 };
  if (isRecord(value)) return { entries: [value], malformed: 0 };
  throw new Error("ISOCTX_COOKIE_IMPORT: JSON must be a cookie array or a {cookies: [...]} object");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Netscape cookie files (curl / yt-dlp form): one cookie per line, seven tab-separated fields
 * (domain, subdomains?, path, secure?, expires, name, value). `#` lines are comments, except
 * `#HttpOnly_<domain>` which marks an HttpOnly cookie. Bad lines are skipped and counted.
 */
function netscapeEntries(text: string): { entries: IsolatedCookie[]; malformed: number } {
  const cookies: IsolatedCookie[] = [];
  let malformed = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) continue;
    let httpOnly = false;
    let body = line;
    if (body.startsWith("#HttpOnly_")) {
      httpOnly = true;
      body = body.slice("#HttpOnly_".length);
    } else if (body.startsWith("#")) {
      continue;
    }
    const fields = body.split("\t");
    if (fields.length < 7) {
      malformed += 1;
      continue;
    }
    const [domain, subdomains, path, secure, expiresText, name] = fields as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const value = fields.slice(6).join("\t");
    const expires = Number(expiresText);
    if (!domain || !COOKIE_NAME.test(name) || !Number.isFinite(expires) || expires < 0) {
      malformed += 1;
      continue;
    }
    cookies.push({
      name,
      value,
      domain,
      path: path || "/",
      secure: secure.toUpperCase() === "TRUE",
      httpOnly,
      hostOnly: subdomains.toUpperCase() !== "TRUE",
      ...(expires > 0 ? { expires } : {}),
    });
  }
  return { entries: cookies, malformed };
}

function finalizeCookies(
  parsed: { entries: unknown[]; malformed: number },
  nowSec: number,
): CookieImportResult {
  const byKey = new Map<string, IsolatedCookie>();
  let malformed = parsed.malformed;
  let taken = 0;
  for (const entry of parsed.entries) {
    taken += 1;
    if (taken > MAX_IMPORTED)
      throw new Error(`ISOCTX_COOKIE_IMPORT: more than ${MAX_IMPORTED} cookies in one import`);
    const cookie = normalizeEntry(entry);
    if (!cookie) {
      malformed += 1;
      continue;
    }
    byKey.set(`${cookie.domain.toLowerCase()}|${cookie.path}|${cookie.name}`, cookie);
  }
  let expiredSkipped = 0;
  const cookies = [...byKey.values()]
    .filter((cookie) => {
      if (cookie.expires !== undefined && cookie.expires <= nowSec) {
        expiredSkipped += 1;
        return false;
      }
      return true;
    })
    .sort(
      (a, b) =>
        a.domain.localeCompare(b.domain) ||
        a.path.localeCompare(b.path) ||
        a.name.localeCompare(b.name),
    );
  return { cookies, expiredSkipped, malformedSkipped: malformed };
}

/** One JSON entry in either the CDP (expires, sameSite) or chrome.cookies shape, or undefined. */
function normalizeEntry(entry: unknown): IsolatedCookie | undefined {
  if (!isRecord(entry)) return undefined;
  const name = typeof entry.name === "string" ? entry.name : "";
  const value = typeof entry.value === "string" ? entry.value : undefined;
  const domain = typeof entry.domain === "string" ? entry.domain : "";
  if (!name || !COOKIE_NAME.test(name) || value === undefined || !domain) return undefined;
  const expiresRaw = entry.expires ?? entry.expirationDate;
  const expires =
    entry.session === true ||
    typeof expiresRaw !== "number" ||
    !Number.isFinite(expiresRaw) ||
    expiresRaw <= 0
      ? undefined
      : expiresRaw;
  const hostOnly =
    entry.hostOnly === true || entry.hostOnly === false ? entry.hostOnly : !domain.startsWith(".");
  const sameSite = typeof entry.sameSite === "string" ? entry.sameSite : undefined;
  return {
    name,
    value,
    domain,
    path: typeof entry.path === "string" && entry.path ? entry.path : "/",
    secure: entry.secure === true,
    httpOnly: entry.httpOnly === true,
    hostOnly,
    ...(sameSite ? { sameSite } : {}),
    ...(expires === undefined ? {} : { expires }),
  };
}

function fromJarCookie(cookie: JarCookie): IsolatedCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path || "/",
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    hostOnly: cookie.hostOnly,
    sameSite: cookie.sameSite,
    ...(cookie.session || cookie.expirationDate === undefined
      ? {}
      : { expires: cookie.expirationDate }),
  };
}

export class IsolatedContexts {
  readonly #deps: IsolatedContextDeps;
  readonly #contexts = new Map<string, ContextRecord>();

  constructor(deps: IsolatedContextDeps) {
    this.#deps = deps;
  }

  /**
   * Creates the context, an about:blank target inside it, loads the cookies, then opens the
   * requested URL there, so the first navigation already carries the jar. Any failure after the
   * context exists rolls everything back: target closed, context disposed, nothing registered.
   */
  async create(input: CreateIsolatedInput): Promise<
    IsolatedContextSummary & {
      cookiesLoaded: number;
      expiredSkipped: number;
      malformedSkipped: number;
    }
  > {
    const name = input.name
      ? isolatedContextName(input.name)
      : `iso-${this.#deps.id?.() ?? Math.random().toString(36).slice(2, 10)}`;
    isolatedContextName(name);
    if (this.#contexts.has(name))
      throw new Error(`ISOCTX_EXISTS: an isolated context named "${name}" already exists`);
    const resolved = await this.#resolve(input);
    let browserContextId: string;
    try {
      browserContextId = await this.#deps.createBrowserContext();
    } catch (error) {
      throw new Error(`ISOCTX_CREATE: Chrome refused a new browser context (${messageOf(error)})`);
    }
    let targetId: string | undefined;
    try {
      targetId = await this.#deps.createTarget(browserContextId, "about:blank");
      if (resolved.cookies.length)
        await this.#deps.setCookies(targetId, browserContextId, toCdpCookies(resolved.cookies));
      const url = input.url && input.url !== "about:blank" ? input.url : "about:blank";
      if (url !== "about:blank") await this.#deps.navigateTarget?.(targetId, url);
      const record: ContextRecord = {
        context: name,
        browserContextId,
        targetId,
        url,
        cookiesLoaded: resolved.cookies.length,
        createdAt: new Date(this.#now()).toISOString(),
        createdMs: this.#now(),
        ...(resolved.account ? { account: resolved.account } : {}),
        ...(resolved.origin ? { origin: resolved.origin } : {}),
      };
      this.#contexts.set(name, record);
      return {
        ...summaryOf(record),
        cookiesLoaded: resolved.cookies.length,
        expiredSkipped: resolved.expiredSkipped,
        malformedSkipped: resolved.malformedSkipped,
      };
    } catch (error) {
      if (targetId !== undefined) await this.#deps.closeTarget(targetId).catch(() => undefined);
      await this.#deps.disposeBrowserContext(browserContextId).catch(() => undefined);
      throw new Error(
        `ISOCTX_CREATE: failed to set up "${name}" (${messageOf(error)}); the context was disposed`,
      );
    }
  }

  /** Loads more cookies (a named jar or imported text) into an existing context's target. */
  async load(
    nameInput: string,
    input: IsolatedCookieSource,
  ): Promise<
    IsolatedContextSummary & { loaded: number; expiredSkipped: number; malformedSkipped: number }
  > {
    const name = isolatedContextName(nameInput);
    const record = this.#contexts.get(name);
    if (!record) throw new Error(`ISOCTX_UNKNOWN: no isolated context named "${name}"`);
    const resolved = await this.#resolve(input);
    if (resolved.cookies.length)
      await this.#deps.setCookies(
        record.targetId,
        record.browserContextId,
        toCdpCookies(resolved.cookies),
      );
    record.cookiesLoaded = resolved.cookies.length;
    if (resolved.account) record.account = resolved.account;
    if (resolved.origin) record.origin = resolved.origin;
    return {
      ...summaryOf(record),
      loaded: resolved.cookies.length,
      expiredSkipped: resolved.expiredSkipped,
      malformedSkipped: resolved.malformedSkipped,
    };
  }

  /**
   * Closes the context's target first, then the context itself, so Chrome discards the partition
   * and its cookies with it. Unknown names report disposed:false instead of throwing.
   */
  async dispose(nameInput: string): Promise<{
    disposed: boolean;
    context: string;
    browserContextId?: string;
  }> {
    const name = isolatedContextName(nameInput);
    const record = this.#contexts.get(name);
    if (!record) return { disposed: false, context: name };
    this.#contexts.delete(name);
    const failures: string[] = [];
    try {
      await this.#deps.closeTarget(record.targetId);
    } catch (error) {
      failures.push(`closing the target (${messageOf(error)})`);
    }
    try {
      await this.#deps.disposeBrowserContext(record.browserContextId);
    } catch (error) {
      failures.push(`disposing the context (${messageOf(error)})`);
    }
    if (failures.length)
      throw new Error(
        `ISOCTX_DISPOSE: "${name}" was forgotten; ${failures.join("; ")} (Chrome discards leftovers on exit)`,
      );
    return { disposed: true, context: name, browserContextId: record.browserContextId };
  }

  async disposeAll(): Promise<{ disposed: string[] }> {
    const names = [...this.#contexts.keys()];
    const disposed: string[] = [];
    for (const name of names) {
      await this.dispose(name).catch(() => undefined);
      disposed.push(name);
    }
    return { disposed };
  }

  list(): IsolatedContextSummary[] {
    return [...this.#contexts.values()].sort((a, b) => a.createdMs - b.createdMs).map(summaryOf);
  }

  async #resolve(input: IsolatedCookieSource): Promise<{
    cookies: IsolatedCookie[];
    expiredSkipped: number;
    malformedSkipped: number;
    account?: string;
    origin?: string;
  }> {
    const nowSec = Math.floor(this.#now() / 1000);
    if (input.jarText !== undefined) {
      const parsed = parseCookieJarText(input.jarText, input.jarFormat, nowSec);
      return {
        cookies: parsed.cookies,
        expiredSkipped: parsed.expiredSkipped,
        malformedSkipped: parsed.malformedSkipped,
      };
    }
    if (input.account !== undefined) {
      if (!input.site)
        throw new Error("ISOCTX_JAR_SITE: loading a named account jar needs the site's url");
      const origin = jarOrigin(input.site);
      const account = accountName(input.account);
      const jar = await this.#deps.readJar(origin, account);
      if (!jar) throw new Error(`ISOCTX_JAR_UNKNOWN: no saved account "${account}" for ${origin}`);
      const finalized = finalizeCookies({ entries: jar.map(fromJarCookie), malformed: 0 }, nowSec);
      return {
        cookies: finalized.cookies,
        expiredSkipped: finalized.expiredSkipped,
        malformedSkipped: finalized.malformedSkipped,
        account,
        origin,
      };
    }
    return { cookies: [], expiredSkipped: 0, malformedSkipped: 0 };
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }
}

function summaryOf(record: ContextRecord): IsolatedContextSummary {
  const summary: IsolatedContextSummary = {
    context: record.context,
    browserContextId: record.browserContextId,
    targetId: record.targetId,
    url: record.url,
    cookiesLoaded: record.cookiesLoaded,
    createdAt: record.createdAt,
  };
  if (record.account) summary.account = record.account;
  if (record.origin) summary.origin = record.origin;
  return summary;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---- Chrome wiring: the only code here that talks to the real browser. ----
//
// Target.createBrowserContext / disposeBrowserContext / createTarget({browserContextId}) are
// browser-level commands: Chrome refuses them (-32000 "Not allowed") on every session an
// extension can open -- chrome.debugger has no browser target, and no in-browser JS context
// may open the DevTools browser socket (its Origin is rejected). The bridge (Node) is the one
// process that can hold a true browser-level CDP WebSocket session, so these calls are
// delegated to it over the executor socket and answered there. Without a connected bridge or
// a configured browser endpoint the failure is typed, never a silent tab-session retry.

let bridgeSocket: WebSocket | undefined;
const browserLevelPending = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const BROWSER_LEVEL_TIMEOUT_MS = 30_000;

/** The executor socket, noted by the CDP forwarder whenever a bridge message arrives. */
export function noteIsolatedBridgeSocket(socket: WebSocket): void {
  bridgeSocket = socket;
}

/** Settles one delegated browser-level call when the bridge's reply lands. */
export function handleIsolatedBrowserReply(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object" || !("kind" in candidate)) return false;
  const message = candidate as { kind?: unknown; id?: unknown; result?: unknown; error?: unknown };
  if (message.kind !== "cdp.result") return false;
  const id = String(message.id ?? "");
  const pending = browserLevelPending.get(id);
  if (!pending) return false;
  browserLevelPending.delete(id);
  if (message.error) pending.reject(new Error(String(message.error)));
  else pending.resolve(message.result ?? {});
  return true;
}

function browserLevelUnavailable(): Error {
  return new Error(
    "ISOCTX_BROWSER_SESSION_UNAVAILABLE: isolated contexts need a browser-level CDP session " +
      "for Target.createBrowserContext/disposeBrowserContext/createTarget, which Chrome refuses " +
      "on extension tab sessions (-32000); the bridge could not open one (no browser endpoint: " +
      "launch Chrome with --remote-debugging-port or set BROWSERKIT_BROWSER_WS_URL for the bridge)",
  );
}

async function browserSend<T>(method: string, params: Record<string, unknown>): Promise<T> {
  const socket = bridgeSocket;
  if (!socket || socket.readyState !== WebSocket.OPEN) throw browserLevelUnavailable();
  const id = crypto.randomUUID();
  const result = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      browserLevelPending.delete(id);
      reject(
        new Error(
          `ISOCTX_BROWSER_LEVEL_TIMEOUT: ${method} was not answered by the bridge browser session in ${BROWSER_LEVEL_TIMEOUT_MS}ms`,
        ),
      );
    }, BROWSER_LEVEL_TIMEOUT_MS);
    browserLevelPending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
  });
  socket.send(JSON.stringify({ kind: "cdp.browserLevel", id, method, params }));
  return result as Promise<T>;
}

/** An attached session for a CDP-created target id; detaches only what it attached itself. */
async function withTargetSession<T>(
  targetId: string,
  run: (sessionId: string) => Promise<T>,
): Promise<T> {
  const attached = await browserSend<{ sessionId?: unknown }>("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const sessionId = attached.sessionId;
  if (typeof sessionId !== "string" || !sessionId)
    throw new Error("ISOCTX_CREATE: Chrome returned no session for the isolated target");
  try {
    return await run(sessionId);
  } finally {
    await browserSend("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }
}

/** CDP Target.createBrowserContext over the bridge's browser-level session (never a tab session). */
export async function createBrowserContextNow(): Promise<string> {
  const result = await browserSend<{ browserContextId?: unknown }>(
    "Target.createBrowserContext",
    {},
  );
  const id = result.browserContextId;
  if (typeof id !== "string" || !id)
    throw new Error("ISOCTX_CREATE: Chrome did not return a browser context id");
  return id;
}

export async function disposeBrowserContextNow(browserContextId: string): Promise<void> {
  await browserSend("Target.disposeBrowserContext", { browserContextId });
}

export async function createTargetInContextNow(
  browserContextId: string,
  url: string,
): Promise<string> {
  const result = await browserSend<{ targetId?: unknown }>("Target.createTarget", {
    url,
    browserContextId,
  });
  const targetId = result.targetId;
  if (typeof targetId !== "string" || !targetId)
    throw new Error("ISOCTX_CREATE: Chrome did not return a target id for the isolated tab");
  return targetId;
}

export async function closeTargetNow(targetId: string): Promise<void> {
  try {
    await browserSend("Target.closeTarget", { targetId });
    return;
  } catch {
    // Fall through to the tab id Chrome assigned the target, if any.
  }
  const targets = await chrome.debugger.getTargets().catch(() => []);
  const found = targets.find((target) => target.id === targetId);
  if (found?.tabId !== undefined) await chrome.tabs.remove(found.tabId).catch(() => undefined);
}

async function setCookiesNow(
  targetId: string,
  browserContextId: string,
  cookies: CdpCookie[],
): Promise<void> {
  await withTargetSession(targetId, (sessionId) =>
    browserSend("Network.setCookies", { cookies, browserContextId, sessionId }),
  );
}

async function navigateTargetNow(targetId: string, url: string): Promise<void> {
  await withTargetSession(targetId, (sessionId) =>
    browserSend("Page.navigate", { url, sessionId }),
  );
}

/** Reads one named saved jar from the browser.accounts store, without touching the live session. */
export async function readSavedJar(
  origin: string,
  account: string,
): Promise<JarCookie[] | undefined> {
  const stored = (await chrome.storage.local.get(ACCOUNT_JARS_STORAGE_KEY))[
    ACCOUNT_JARS_STORAGE_KEY
  ] as AccountStoreData | undefined;
  return stored?.origins?.[origin]?.jars?.[account]?.cookies;
}

let browserContexts: IsolatedContexts | undefined;

/** The contexts on the real browser; browser-level calls delegate to the bridge (see above). */
export function chromeIsolatedContexts(): IsolatedContexts {
  browserContexts ??= new IsolatedContexts({
    createBrowserContext: createBrowserContextNow,
    disposeBrowserContext: disposeBrowserContextNow,
    createTarget: (browserContextId, url) => createTargetInContextNow(browserContextId, url),
    closeTarget: closeTargetNow,
    setCookies: setCookiesNow,
    navigateTarget: navigateTargetNow,
    readJar: readSavedJar,
  });
  return browserContexts;
}
