import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseTrailingJson, runGraft } from "./cli-exec.mjs";

const TEST_HOST = "mac-soak-keychain.example.test";
const TEST_USER = "soak-keychain-user";
const VAULT_SERVICE = "graft-agent-vault";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const KEYCHAIN_ENTRY = join(REPO_ROOT, "browser", "packages", "credentials", "dist", "index.js");

function vaultDataDir() {
  if (process.env.BROWSERKIT_HOME) return process.env.BROWSERKIT_HOME;
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "browserkit");
  }
  return join(homedir(), ".local", "share", "browserkit");
}

async function loadKeychainModule() {
  return import(pathToFileURL(KEYCHAIN_ENTRY).href);
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runKeychainPhase() {
  const statusRes = await runGraft(["signin", "status", "--json"], { timeoutMs: 20_000 });
  const statusJson = parseTrailingJson(statusRes.stdout);
  if (!statusJson?.available) {
    return {
      ok: false,
      step: "status",
      status: statusJson,
      error: "OS keychain reported unavailable",
    };
  }
  const { OsKeychain } = await loadKeychainModule();
  const keychain = new OsKeychain({ directory: vaultDataDir() });
  const item = { service: VAULT_SERVICE, account: `default|${TEST_HOST}|${TEST_USER}` };
  const initialSecret = `soak-pass-v1-${Date.now()}`;
  const updatedSecret = `soak-pass-v2-${Date.now()}`;
  try {
    const grant1 = await runGraft(["signin", "grant", TEST_HOST, TEST_USER], {
      input: `${initialSecret}\n`,
      timeoutMs: 20_000,
    });
    const read1 = await withTimeout(keychain.get(item), 15_000, "keychain.get(initial)");
    const grant2 = await runGraft(["signin", "grant", TEST_HOST, TEST_USER], {
      input: `${updatedSecret}\n`,
      timeoutMs: 20_000,
    });
    const read2 = await withTimeout(keychain.get(item), 15_000, "keychain.get(updated)");
    const remove = await runGraft(["signin", "remove", TEST_HOST, TEST_USER], {
      timeoutMs: 20_000,
    });
    const readAfter = await withTimeout(keychain.get(item), 15_000, "keychain.get(after-delete)");
    const ok =
      grant1.code === 0 &&
      read1 === initialSecret &&
      grant2.code === 0 &&
      read2 === updatedSecret &&
      remove.code === 0 &&
      readAfter === undefined;
    return {
      ok,
      backend: statusJson.backend,
      saveMatched: read1 === initialSecret,
      updateMatched: read2 === updatedSecret,
      deleteCleared: readAfter === undefined,
    };
  } finally {
    await runGraft(["signin", "remove", TEST_HOST, TEST_USER], { timeoutMs: 10_000 }).catch(
      () => undefined,
    );
  }
}
