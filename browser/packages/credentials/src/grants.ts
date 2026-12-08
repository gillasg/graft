import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeIndex } from "./vault.js";

// Who may take a saved login out of Agent Accounts, and how often. Each site has one decision:
// `always` (the default, so sign-ins keep working), `once` (one release, then it asks again),
// `turn` (releases until the turn ends) or `deny`. Every release is capped per hour and per day,
// and every decision lands in an append-only audit ring. The ring never holds a password, a code
// or a username: only the site, the decision and when.

export type GrantDecision = "once" | "turn" | "always" | "deny";
export const GRANT_DECISIONS: readonly GrantDecision[] = ["once", "turn", "always", "deny"];

export interface GrantPolicy {
  decision: GrantDecision;
  /** For `turn`: the turn the grant belongs to. */
  turn?: string;
  /** For `once`: set once the one release was used. */
  used?: boolean;
  setAt: number;
}

export interface GrantAudit {
  at: number;
  host: string;
  event: "set" | "release" | "refused";
  decision: GrantDecision;
  reason?: "deny" | "once-used" | "turn-ended" | "hour-cap" | "day-cap";
}

export interface GrantLimits {
  maxReleasesPerHour: number;
  maxReleasesPerDay: number;
}

export const DEFAULT_GRANT_LIMITS: GrantLimits = { maxReleasesPerHour: 20, maxReleasesPerDay: 100 };
export const GRANT_AUDIT_MAX = 500;
const FILE = "vault-grants.json";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface GrantFile {
  version: 1;
  policies: Record<string, GrantPolicy>;
  releases: Record<string, number[]>;
  audit: GrantAudit[];
}

export class VaultGrants {
  constructor(
    private readonly directory: string,
    private readonly limits: GrantLimits = DEFAULT_GRANT_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  async policy(host: string): Promise<GrantPolicy> {
    return (await this.#read()).policies[host] ?? { decision: "always", setAt: 0 };
  }

  async set(host: string, decision: GrantDecision, turn?: string): Promise<void> {
    if (!GRANT_DECISIONS.includes(decision)) throw new Error(`INVALID_GRANT: ${String(decision)}`);
    const file = await this.#read();
    file.policies[host] = { decision, setAt: this.now(), ...(turn ? { turn } : {}) };
    this.#audit(file, { host, event: "set", decision });
    await this.#write(file);
  }

  /** Takes one release for `host`, or says why not. Counts and audits either way. */
  async release(
    host: string,
    turn?: string,
  ): Promise<{ ok: true } | { ok: false; reason: NonNullable<GrantAudit["reason"]> }> {
    const file = await this.#read();
    const policy = file.policies[host] ?? { decision: "always" as const, setAt: 0 };
    const now = this.now();
    const recent = (file.releases[host] ?? []).filter((at) => now - at < DAY);
    const reason = refusal(policy, turn, recent, now, this.limits);
    if (reason) {
      this.#audit(file, { host, event: "refused", decision: policy.decision, reason });
      await this.#write(file);
      return { ok: false, reason };
    }
    file.releases[host] = [...recent, now];
    if (policy.decision === "once") file.policies[host] = { ...policy, used: true };
    this.#audit(file, { host, event: "release", decision: policy.decision });
    await this.#write(file);
    return { ok: true };
  }

  async audit(): Promise<GrantAudit[]> {
    return (await this.#read()).audit;
  }

  #audit(file: GrantFile, entry: Omit<GrantAudit, "at">): void {
    file.audit.push({ at: this.now(), ...entry });
    if (file.audit.length > GRANT_AUDIT_MAX)
      file.audit.splice(0, file.audit.length - GRANT_AUDIT_MAX);
  }

  async #read(): Promise<GrantFile> {
    try {
      const value = JSON.parse(await readFile(join(this.directory, FILE), "utf8")) as GrantFile;
      return {
        version: 1,
        policies: value.policies ?? {},
        releases: value.releases ?? {},
        audit: Array.isArray(value.audit) ? value.audit : [],
      };
    } catch {
      return { version: 1, policies: {}, releases: {}, audit: [] };
    }
  }

  async #write(file: GrantFile): Promise<void> {
    await writeIndex(this.directory, FILE, file);
  }
}

function refusal(
  policy: GrantPolicy,
  turn: string | undefined,
  recent: number[],
  now: number,
  limits: GrantLimits,
): GrantAudit["reason"] {
  if (policy.decision === "deny") return "deny";
  if (policy.decision === "once" && policy.used) return "once-used";
  if (policy.decision === "turn" && (!turn || turn !== policy.turn)) return "turn-ended";
  if (recent.filter((at) => now - at < HOUR).length >= limits.maxReleasesPerHour) return "hour-cap";
  if (recent.length >= limits.maxReleasesPerDay) return "day-cap";
  return undefined;
}
