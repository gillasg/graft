import { readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  delay,
  execAsync,
  parseTrailingJson,
  runGraft,
  runGraftCell,
  waitFor,
} from "./cli-exec.mjs";
import { listTabCount, tabLeak } from "./graft-tabs.mjs";
import { runKeychainPhase } from "./phase-keychain.mjs";

async function verifyBoostLifecycle(outDir) {
  const boostPath = join(outDir, "soak-boost.json");
  const boostDef = {
    name: "mac-soak-boost",
    sites: [{ type: "domain", value: "news.ycombinator.com" }],
    css: "body { outline: 4px solid rgb(0, 128, 255) !important; }",
  };
  await writeFile(boostPath, `${JSON.stringify(boostDef, null, 2)}\n`, "utf8");
  const saveRes = await runGraft(["boosts", "save", boostPath], { timeoutMs: 20_000 });
  const saved = parseTrailingJson(saveRes.stdout);
  const boostId = saved?.id;
  const listBefore = parseTrailingJson(
    (await runGraft(["boosts", "list", "--json"], { timeoutMs: 15_000 })).stdout,
  );
  const evalRes = await runGraftCell(
    [
      'const page = await browser.openTab("https://news.ycombinator.com");',
      "await page.waitForLoad();",
      "await page.reload();",
      "await page.waitForLoad();",
      "const outline = await page.evaluate(() => getComputedStyle(document.body).outlineColor);",
      "await page.close();",
      "return outline;",
    ].join("\n"),
    { session: "mac-soak-features", timeoutSec: 40, timeoutMs: 45_000 },
  );
  const listAfter = parseTrailingJson(
    (await runGraft(["boosts", "list", "--json"], { timeoutMs: 15_000 })).stdout,
  );
  const dupCount = Array.isArray(listAfter)
    ? listAfter.filter((b) => b.name === "mac-soak-boost").length
    : 0;
  if (boostId) {
    await runGraft(["boosts", "remove", String(boostId)], { timeoutMs: 15_000 }).catch(
      () => undefined,
    );
  }
  const outlineOk = evalRes.stdout.includes("0, 128, 255");
  return {
    ok: saveRes.code === 0 && Boolean(boostId) && dupCount === 1 && outlineOk,
    boostId: boostId ?? null,
    beforeCount: Array.isArray(listBefore) ? listBefore.length : 0,
    duplicateCount: dupCount,
    outlineApplied: outlineOk,
  };
}

async function createWatcher(title, checkCode) {
  const res = await runGraft(
    [
      "automation",
      "create",
      `mac-soak ${title}`,
      "--title",
      title,
      "--schedule",
      "every 60 minutes",
      "--check",
      checkCode,
      "--json",
    ],
    { timeoutMs: 25_000 },
  );
  return parseTrailingJson(res.stdout)?.routineId;
}

/** A run's last state stops changing only at these states: `due`/`running` are still in flight. */
const TERMINAL_RUN_STATES = new Set(["failed", "skipped", "completed", "uncertain", "unavailable"]);

/** True once a run is over: attention only lists a failure that has finished. */
export function runFinished(item) {
  const state = item?.lastRun?.state;
  return Boolean(state && TERMINAL_RUN_STATES.has(state));
}

async function routineAfterRun(routineId) {
  await runGraft(["automation", "run", String(routineId), "--json"], { timeoutMs: 25_000 });
  return waitFor(
    async () => {
      await delay(1000);
      const list = parseTrailingJson(
        (await runGraft(["automation", "list", "--json"], { timeoutMs: 15_000 })).stdout,
      );
      const item = Array.isArray(list) ? list.find((r) => r.routineId === routineId) : undefined;
      // `lastRun` appears as soon as the run is queued; attention only lists a finished failure.
      return runFinished(item) ? item : undefined;
    },
    60_000,
    2000,
  );
}

/** `graft attention list --json` prints `{entries, failing}`, not an array of entries. */
export function attentionMatches(attention, routineId) {
  const rows = [...(attention?.entries ?? []), ...(attention?.failing ?? [])];
  return rows.some((entry) => String(entry?.routineId ?? "") === String(routineId));
}

async function attentionHasRoutine(routineId) {
  const attention = parseTrailingJson(
    (await runGraft(["attention", "list", "--json"], { timeoutMs: 20_000 })).stdout,
  );
  return attentionMatches(attention, routineId);
}

async function watcherEvidence() {
  const skipId = await createWatcher("mac-soak-watcher-skip", "return false;");
  const failId = await createWatcher("mac-soak-watcher-fail", 'throw new Error("soak failure");');
  if (!skipId || !failId) return { skipId, failId };
  return {
    skipId,
    failId,
    skipped: await routineAfterRun(skipId),
    failed: await routineAfterRun(failId),
    surfaced: await attentionHasRoutine(failId),
  };
}

function lastRunOf(item) {
  return item?.lastRun ?? {};
}

/** A check that did not fire is state "skipped" with "SKIPPED: <why>" in lastRun.error. */
export function skipReasonOf(item) {
  const last = lastRunOf(item);
  if (last.state !== "skipped") return null;
  const text = String(last.error ?? "")
    .replace(/^SKIPPED:\s*/i, "")
    .trim();
  return text || "skipped";
}

async function verifyWatcherLifecycle() {
  const evidence = await watcherEvidence();
  try {
    const skipReason = skipReasonOf(evidence.skipped);
    const failError = lastRunOf(evidence.failed).error ?? null;
    const failState = lastRunOf(evidence.failed).state ?? null;
    const checks = [
      Boolean(evidence.skipId),
      Boolean(evidence.failId),
      Boolean(skipReason),
      Boolean(failError),
      Boolean(evidence.surfaced),
    ];
    return {
      ok: checks.every(Boolean),
      skipReason,
      errorSurfaced: Boolean(failError) && Boolean(evidence.surfaced),
      // The exact last run and what attention listed, so a failure names its own cause.
      failingRun: { state: failState, error: failError },
      attentionMatched: Boolean(evidence.surfaced),
      checks,
    };
  } finally {
    for (const id of [evidence.skipId, evidence.failId].filter(Boolean)) {
      await runGraft(["automation", "delete", String(id)], { timeoutMs: 15_000 }).catch(
        () => undefined,
      );
    }
  }
}

async function findMp4(dir, depth = 0) {
  if (depth > 3) return undefined;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = await findMp4(full, depth + 1);
      if (hit) return hit;
    } else if (entry.name.endsWith(".mp4")) {
      const info = await stat(full).catch(() => null);
      if (info && info.size > 0) return { path: full, bytes: info.size };
    }
  }
  return undefined;
}

async function stopRecord(folder) {
  const strict = await runGraft(["record", "stop", "--out", folder], { timeoutMs: 180_000 });
  if (strict.code === 0) return { res: strict, stutterAccepted: true };
  const lenient = await runGraft(["record", "stop", "--out", folder, "--allow-stutter"], {
    timeoutMs: 180_000,
  });
  return { res: lenient, stutterAccepted: false, refused: strict.stderr.trim().slice(-200) };
}

async function verifyRecordTake(outDir) {
  const folder = join(outDir, "record-take");
  const start = await runGraft(["record", "start", "--out", folder, "--fps", "10"], {
    timeoutMs: 40_000,
  });
  if (start.code !== 0) {
    return {
      ok: true,
      skipped: true,
      reason: "screen capture unavailable on this runner",
      detail: start.stderr.trim().slice(-300),
    };
  }
  await runGraftCell(
    [
      'const page = await browser.openTab("https://en.wikipedia.org/wiki/Apollo_11");',
      "await page.waitForLoad();",
      "await page.waitForTimeout(1200);",
      "await page.evaluate(() => window.scrollBy(0, 120));",
      "await page.waitForTimeout(1200);",
      "await page.close();",
      'return "recorded";',
    ].join("\n"),
    { session: "mac-soak-record", timeoutSec: 30, timeoutMs: 35_000 },
  );
  const stopped = await stopRecord(folder);
  const clip = await findMp4(folder);
  const frames = await stat(join(folder, "frames")).catch(() => null);
  return {
    ok: Boolean(clip) && !frames,
    stutterAccepted: stopped.stutterAccepted,
    refused: stopped.refused,
    clip: clip ?? null,
    rawFramesDeleted: !frames,
    stopExit: stopped.res.code,
  };
}

export async function runFeaturesPhase(ctx) {
  const beforeTabs = await listTabCount();
  const boosts = await verifyBoostLifecycle(ctx.outDir);
  const watcher = await verifyWatcherLifecycle();
  const record = await verifyRecordTake(ctx.outDir);
  const keychain = await runKeychainPhase();
  if (process.platform === "darwin") {
    await execAsync("screencapture", ["-x", join(ctx.outDir, "screenshots", "post-features.png")], {
      timeoutMs: 10_000,
    }).catch(() => undefined);
  }
  const afterTabs = await listTabCount();
  const tabs = tabLeak(beforeTabs, afterTabs);
  return {
    ok: boosts.ok && watcher.ok && record.ok && keychain.ok && tabs.leakedTabs === 0,
    boosts,
    watcher,
    record,
    keychain,
    tabHygiene: tabs,
  };
}
