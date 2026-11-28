import { AGENT_PASSWORD_MANAGER, OsKeychain } from "@browserkit/credentials";
import { bridgeDataDirectory } from "@browserkit/tools/site-to-api";

// Whether Agent Accounts can reach the OS keychain. Only its name and state leave
// this module: never an account, a password or a secret.

export type PasswordManagerState = "unlocked" | "locked" | "not_set_up" | "unavailable";

export interface PasswordManagerStatus {
  provider: string | null;
  state: PasswordManagerState;
}

const TTL_MS = 60_000;
let cached: { at: number; value: PasswordManagerStatus } | undefined;
let pending: Promise<PasswordManagerStatus> | undefined;

/** Cached for a minute: reading settings must not spawn the keychain tool every time. */
export function readPasswordManagerStatus(): Promise<PasswordManagerStatus> {
  if (cached && Date.now() - cached.at < TTL_MS) return Promise.resolve(cached.value);
  pending ??= probe()
    .catch((): PasswordManagerStatus => ({ provider: null, state: "unavailable" }))
    .then((value) => {
      cached = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

/** After a grant or revoke the next read probes again. */
export function forgetPasswordManagerStatus(): void {
  cached = undefined;
}

async function probe(): Promise<PasswordManagerStatus> {
  const status = await new OsKeychain({ directory: bridgeDataDirectory() }).status();
  return status.available
    ? { provider: AGENT_PASSWORD_MANAGER, state: "unlocked" }
    : { provider: null, state: "unavailable" };
}
