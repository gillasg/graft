import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  linuxDelete,
  linuxGet,
  linuxProbe,
  linuxSet,
  macDelete,
  macGet,
  macProbe,
  macSet,
  parseMacSecret,
  saysUnavailable,
  windowsProbe,
  windowsProtect,
  windowsUnprotect,
  type KeychainCall,
  type KeychainItem,
  type KeychainPlatform,
  linuxDecode,
} from "./backends.js";
import { runCommand, type RunResult, type Runner } from "./runner.js";

export * from "./backends.js";
export { runCommand, type RunResult, type Runner } from "./runner.js";

// The one place Graft keeps secrets: the operating system's own keychain. When it cannot be
// reached (a headless Linux box with no Secret Service) every call answers KEYCHAIN_UNAVAILABLE
// and nothing is written anywhere else: Graft then hands the sign-in to the user.

export const KEYCHAIN_UNAVAILABLE = "KEYCHAIN_UNAVAILABLE";

export class KeychainUnavailable extends Error {
  readonly code = KEYCHAIN_UNAVAILABLE;
  constructor(detail = "the OS keychain is not available") {
    super(`${KEYCHAIN_UNAVAILABLE}: ${detail}`);
  }
}

export interface KeychainStatus {
  available: boolean;
  /** What the user sees: "macOS Keychain", "Windows Credential Manager (DPAPI)", "Secret Service". */
  backend: string;
  detail?: string;
}

export interface SecretStore {
  status(): Promise<KeychainStatus>;
  set(item: KeychainItem, secret: string): Promise<void>;
  get(item: KeychainItem): Promise<string | undefined>;
  delete(item: KeychainItem): Promise<void>;
}

const NAMES: Record<KeychainPlatform, string> = {
  darwin: "macOS Keychain",
  linux: "Secret Service",
  win32: "Windows Credential Manager (DPAPI)",
};

export interface OsKeychainOptions {
  platform?: NodeJS.Platform;
  run?: Runner;
  /** Graft's data folder: Windows keeps DPAPI ciphertext (never plain text) under it. */
  directory: string;
}

export class OsKeychain implements SecretStore {
  readonly platform: KeychainPlatform | undefined;
  readonly #run: Runner;
  readonly #directory: string;

  constructor(options: OsKeychainOptions) {
    const helper = options.run ? undefined : process.env.GRAFT_KEYCHAIN_HELPER;
    const platform = helper ? "linux" : (options.platform ?? process.platform);
    this.platform =
      platform === "darwin" || platform === "linux" || platform === "win32" ? platform : undefined;
    this.#run = options.run ?? (helper ? helperRunner(helper) : runCommand);
    this.#directory = options.directory;
  }

  async status(): Promise<KeychainStatus> {
    const backend = this.platform ? NAMES[this.platform] : "None";
    if (!this.platform) return { available: false, backend, detail: "unsupported system" };
    const probe = { darwin: macProbe, linux: linuxProbe, win32: windowsProbe }[this.platform];
    const result = await this.#run(probe.command, probe.args, probe.input);
    const failed = this.#failure(probe, result, true);
    return failed ? { available: false, backend, detail: failed } : { available: true, backend };
  }

  async set(item: KeychainItem, secret: string): Promise<void> {
    if (this.platform === "win32") return this.#windowsSet(item, secret);
    const call =
      this.platform === "darwin" ? macSet(item, secret) : linuxSet(item, secret, label(item));
    await this.#call(call);
  }

  async get(item: KeychainItem): Promise<string | undefined> {
    if (this.platform === "win32") return this.#windowsGet(item);
    const call = this.platform === "darwin" ? macGet(item) : linuxGet(item);
    const result = await this.#call(call, true);
    if (result.code !== 0) return undefined;
    const value =
      this.platform === "darwin" ? parseMacSecret(result.stdout) : linuxDecode(result.stdout);
    return value || undefined;
  }

  async delete(item: KeychainItem): Promise<void> {
    if (this.platform === "win32") {
      await rm(this.#windowsPath(item), { force: true });
      return;
    }
    await this.#call(this.platform === "darwin" ? macDelete(item) : linuxDelete(item), true);
  }

  /** Runs a call; a missing item may be allowed, an unreachable keychain never is. */
  async #call(call: KeychainCall, absentOk = false): Promise<RunResult> {
    if (!this.platform) throw new KeychainUnavailable("unsupported system");
    const result = await this.#run(call.command, call.args, call.input);
    const failed = this.#failure(call, result, absentOk);
    if (failed) throw new KeychainUnavailable(failed);
    return result;
  }

  #failure(call: KeychainCall, result: RunResult, absentOk: boolean): string | undefined {
    if (result.missing) return `${call.command} is not installed`;
    if (result.code === 0) return undefined;
    if (saysUnavailable(result.stderr)) return result.stderr.trim().slice(0, 200);
    // An item that is not there: `secret-tool lookup` exits 1 silently, `security` exits 44.
    if (absentOk) return undefined;
    return (result.stderr.trim() || `${call.command} failed`).slice(0, 200);
  }

  #windowsPath(item: KeychainItem): string {
    const name = createHash("sha256").update(entropyOf(item)).digest("hex").slice(0, 40);
    return join(this.#directory, "agent-keychain", name + ".dpapi");
  }

  async #windowsSet(item: KeychainItem, secret: string): Promise<void> {
    const result = await this.#call(windowsProtect(secret, entropyOf(item)));
    const cipher = result.stdout.trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(cipher))
      throw new KeychainUnavailable("DPAPI gave no ciphertext");
    await mkdir(join(this.#directory, "agent-keychain"), { recursive: true });
    await writeFile(this.#windowsPath(item), cipher, { mode: 0o600 });
  }

  async #windowsGet(item: KeychainItem): Promise<string | undefined> {
    const cipher = await readFile(this.#windowsPath(item), "utf8").catch(() => undefined);
    if (!cipher) return undefined;
    const result = await this.#call(windowsUnprotect(cipher, entropyOf(item)), true);
    return result.code === 0 && result.stdout ? result.stdout : undefined;
  }
}

/**
 * Browser end-to-end tests stand a Node script in for `secret-tool` on every OS, so a sign-in can
 * run against a known login without touching the machine's real keychain.
 */
function helperRunner(helper: string): Runner {
  return (command, args, input) => runCommand(process.execPath, [helper, command, ...args], input);
}

function entropyOf(item: KeychainItem): string {
  return `${item.service}\n${item.account}`;
}

function label(item: KeychainItem): string {
  return `Graft ${item.service}: ${item.account}`.slice(0, 200);
}

/** A store held in memory, for tests and for a caller that must never touch the real keychain. */
export function memorySecretStore(available = true): SecretStore & { size(): number } {
  const items = new Map<string, string>();
  const key = (item: KeychainItem) => entropyOf(item);
  const guard = () => {
    if (!available) throw new KeychainUnavailable();
  };
  return {
    status: async () => ({ available, backend: "Memory" }),
    set: async (item, secret) => {
      guard();
      items.set(key(item), secret);
    },
    get: async (item) => {
      guard();
      return items.get(key(item));
    },
    delete: async (item) => {
      guard();
      items.delete(key(item));
    },
    size: () => items.size,
  };
}
