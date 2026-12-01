import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cdpTargets, execAsync, parseTrailingJson, runGraft, waitFor } from "./cli-exec.mjs";
import { auditDaemonLog } from "./daemon-audit.mjs";
import { listTabCount } from "./graft-tabs.mjs";

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function waitForDoctorReady(timeoutMs = 60_000) {
  let latest;
  const ok = await waitFor(
    async () => {
      const res = await runGraft(["doctor", "--json"], { timeoutMs: 20_000 });
      const parsed = parseTrailingJson(res.stdout);
      if (!parsed || !Array.isArray(parsed.checks)) return undefined;
      latest = parsed;
      const required = ["daemon", "protocol", "extension", "supervisor", "model", "data"];
      const ready = required.every(
        (name) => parsed.checks.find((item) => item.name === name)?.status === "ok",
      );
      return ready ? parsed : undefined;
    },
    timeoutMs,
    2000,
  );
  return ok ?? latest;
}

async function checkNativeManifest() {
  if (process.platform !== "darwin") return { checked: false, exists: false };
  const path = join(
    homedir(),
    "Library",
    "Application Support",
    "Google",
    "Chrome for Testing",
    "NativeMessagingHosts",
    "com.graft.native_host.json",
  );
  const exists = await fileExists(path);
  let allowedOrigin = "";
  if (exists) {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    allowedOrigin = parsed.allowed_origins?.[0] ?? "";
  }
  return { checked: true, path, exists, allowedOrigin };
}

async function checkLaunchdDaemon() {
  if (process.platform !== "darwin") return { checked: false, running: false };
  const uid = process.getuid?.() ?? 501;
  const res = await execAsync("launchctl", ["print", `gui/${uid}/com.graft.daemon`], {
    timeoutMs: 10_000,
  });
  return {
    checked: true,
    exitCode: res.code,
    running: res.code === 0 && res.stdout.includes("state = running"),
  };
}

export async function runHealthPhase(ctx) {
  const versionRes = await runGraft(["--version"], { timeoutMs: 10_000 });
  const doctor = await waitForDoctorReady(60_000);
  const statusRes = await runGraft(["status", "--json"], { timeoutMs: 15_000 });
  const browsersRes = await runGraft(["browsers", "--json"], { timeoutMs: 15_000 });
  const manifest = await checkNativeManifest();
  const launchd = await checkLaunchdDaemon();
  const targets = ctx.cdpPort ? await cdpTargets(ctx.cdpPort).catch(() => []) : [];
  const daemon = await auditDaemonLog();
  const tabBaseline = await listTabCount();
  const statusJson = parseTrailingJson(statusRes.stdout);
  const browsersJson = parseTrailingJson(browsersRes.stdout);
  const required = ["daemon", "protocol", "extension", "supervisor", "model", "data"];
  const checks = doctor?.checks ?? [];
  const failing = required.filter(
    (name) => checks.find((item) => item.name === name)?.status !== "ok",
  );
  const ok =
    versionRes.code === 0 &&
    failing.length === 0 &&
    Boolean(statusJson?.running) &&
    (statusJson?.browsers ?? 0) >= 1;
  return {
    ok,
    version: versionRes.stdout.trim(),
    failingChecks: failing,
    doctor,
    status: statusJson,
    browsers: browsersJson?.browsers ?? [],
    nativeManifest: manifest,
    launchd,
    cdpTargetCount: targets.length,
    daemon,
    tabBaseline,
  };
}
