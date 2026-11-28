import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { browserkitHome, readBlockedSites, saveBlockedSites } from "@browserkit/tools/host";

// Graft used to keep its own blocked list in its data folder; it now lives in browserkit's home,
// shared with browserkit. The old copy is merged once at startup and left in place.
//
// Sign-in no longer uses an external password manager (Agent Accounts lives in the
// OS keychain), so the old password-manager.json files go: they held a Bitwarden session key.

export async function migrateGraftSettings(dataDirectory: string): Promise<void> {
  const home = browserkitHome();
  await removeOldPasswordManager(dataDirectory, home);
  await migrateSiteRules(dataDirectory, home);
}

async function removeOldPasswordManager(dataDirectory: string, home: string): Promise<void> {
  for (const directory of [dataDirectory, home])
    await rm(join(directory, "password-manager.json"), { force: true }).catch(() => undefined);
}

async function migrateSiteRules(dataDirectory: string, home: string): Promise<void> {
  const old = await readJson<{ blocked?: unknown }>(join(dataDirectory, "site-rules.json"));
  const blocked = Array.isArray(old?.blocked) ? old.blocked.map(String) : [];
  if (!blocked.length) return;
  const current = await readBlockedSites(home);
  const merged = [...new Set([...current, ...blocked])].sort();
  if (merged.length !== current.length) await saveBlockedSites(merged, home);
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}
