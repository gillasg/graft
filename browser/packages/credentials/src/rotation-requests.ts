import { hostOf } from "./match.js";
import type { AgentVault } from "./vault.js";
import { PasswordRotation, type RotationRules } from "./password-rotation.js";

// The machine's half of bu.changePassword(). The engine finds the site's change page and types
// into it; this side keeps the rotation: the old password is read from Agent Accounts, the new one
// is held as pending until the engine reports the site's answer, then saved (confirm) or dropped
// with the old one kept (rollback). One rotation per profile and host at a time.

export type RotationRequest =
  | {
      credential: "rotation-begin";
      url: string;
      changeUrl: string;
      account?: string;
      passwordRules?: string;
    }
  | { credential: "rotation-finish"; url: string; ok: boolean };

export type RotationAnswer =
  | { started: true; username: string; oldPassword: string; newPassword: string }
  | { started: false; error: "NO_SAVED_LOGIN" | "CHOOSE_ACCOUNT" | "ROTATION_BUSY" }
  | { finished: boolean; state: string };

interface Running {
  rotation: PasswordRotation;
}

const running = new Map<string, Running>();

const keyOf = (browser: string | undefined, host: string) => `${browser ?? ""}|${host}`;

export async function beginRotation(
  vault: AgentVault,
  request: Extract<RotationRequest, { credential: "rotation-begin" }>,
  browser: string | undefined,
): Promise<RotationAnswer> {
  const host = hostOf(request.url) ?? "";
  const key = keyOf(browser, host);
  if (running.get(key)?.rotation.state === "pending")
    return { started: false, error: "ROTATION_BUSY" };
  const logins = await vault.logins(browser, request.url, request.account);
  if (!logins.length) return { started: false, error: "NO_SAVED_LOGIN" };
  const login = logins[0];
  if (logins.length > 1 || !login) return { started: false, error: "CHOOSE_ACCOUNT" };
  const rotation = new PasswordRotation({
    current: async () => login.password,
    save: async (password) => {
      await vault.saveAgentLogin({
        ...(browser ? { profile: browser } : {}),
        url: `https://${login.name}/`,
        username: login.username,
        password,
      });
    },
  });
  rotation.resolved(request.changeUrl);
  const rules: RotationRules = request.passwordRules
    ? { passwordRules: request.passwordRules }
    : {};
  const pair = await rotation.begin(rules);
  running.set(key, { rotation });
  return { started: true, username: login.username, ...pair };
}

export async function finishRotation(
  request: Extract<RotationRequest, { credential: "rotation-finish" }>,
  browser: string | undefined,
): Promise<RotationAnswer> {
  const key = keyOf(browser, hostOf(request.url) ?? "");
  const entry = running.get(key);
  if (!entry || entry.rotation.state !== "pending") return { finished: false, state: "idle" };
  running.delete(key);
  // A save that fails on confirm leaves the old password: the rotation reports it rolled back.
  if (request.ok) {
    try {
      await entry.rotation.confirm();
    } catch {
      await entry.rotation.rollback().catch(() => undefined);
    }
  } else await entry.rotation.rollback();
  return { finished: true, state: entry.rotation.state };
}
