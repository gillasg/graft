import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { delay, execAsync, parseTrailingJson, runGraft, waitFor } from "./cli-exec.mjs";

async function listTabCount() {
  const res = await runGraft(["tabs", "--json"], { timeoutMs: 15_000 });
  const tabs = parseTrailingJson(res.stdout);
  if (!Array.isArray(tabs)) return { total: 0, nonUi: 0, tabs: [] };
  const nonUi = tabs.filter((tab) => !tab.graftUi);
  return { total: tabs.length, nonUi: nonUi.length, tabs };
}

async function verifyBoostLifecycle(outDir) {
  const boostPath = join(outDir, "soak-boost.json");
  const boostDef = {
    name: "mac-soak-boost",
    sites: [{ type: "domain", value: "example.com" }],
    css: "body { outline: 4px solid rgb(0, 128, 255) !important; }",
  };
  await writeFile(boostPath, `${JSON.stringify(boostDef, null, 2)}\n`, "utf8");
  const saveRes = await runGraft(["boosts", "save", boostPath], { timeoutMs: 20_000 });
  const saved = parseTrailingJson(saveRes.stdout);
  const boostId = saved?.id;
  const listBefore = parseTrailingJson(
    (await runGraft(["boosts", "list", "--json"], { timeoutMs: 15_000 })).stdout,
  );
  const checkCell = [
    'const page = await browser.openTab("https://example.com");',
    "await page.waitForLoad();",
    "await page.reload();",
    "await page.waitForLoad();",
    "const outline = await page.evaluate(() => getComputedStyle(document.body).outlineColor);",
    "await page.close();",
    "return outline;",
  ].join("\n");
  const evalRes = await runGraft(
    ["repl", "--session", "mac-soak-features", "--timeout", "40", checkCell],
    { timeoutMs: 45_000 },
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

async function verifyWatcherLifecycle() {
  const checkCode = [
    'const page = await browser.openTab("https://example.com");',
    "const title = await page.title();",
    "await page.close();",
    "return title;",
  ].join(" ");
  const createRes = await runGraft(
    [
      "automation",
      "create",
      "Check example.com title for mac-soak",
      "--title",
      "mac-soak-watcher",
      "--schedule",
      "every 60 minutes",
      "--check",
      checkCode,
      "--json",
    ],
    { timeoutMs: 25_000 },
  );
  const created = parseTrailingJson(createRes.stdout);
  const routineId = created?.routineId;
  if (!routineId) {
    return { ok: false, error: "Failed to create watcher", stderr: createRes.stderr.slice(0, 300) };
  }
  try {
    const runRes = await runGraft(["automation", "run", String(routineId), "--json"], {
      timeoutMs: 20_000,
    });
    const finished = await waitFor(
      async () => {
        await delay(1000);
        const listRes = await runGraft(["automation", "list", "--json"], { timeoutMs: 15_000 });
        const items = parseTrailingJson(listRes.stdout);
        const item = Array.isArray(items)
          ? items.find((r) => r.routineId === routineId)
          : undefined;
        return item?.lastRun ? item : undefined;
      },
      45_000,
      2000,
    );
    return {
      ok: createRes.code === 0 && runRes.code === 0 && Boolean(finished?.lastRun),
      routineId,
      lastRun: finished?.lastRun ?? null,
    };
  } finally {
    await runGraft(["automation", "delete", String(routineId)], { timeoutMs: 15_000 }).catch(
      () => undefined,
    );
  }
}

export async function runFeaturesPhase(ctx) {
  const beforeTabs = await listTabCount();
  const boosts = await verifyBoostLifecycle(ctx.outDir);
  const watcher = await verifyWatcherLifecycle();
  if (process.platform === "darwin") {
    await execAsync("screencapture", ["-x", join(ctx.outDir, "screenshots", "post-features.png")], {
      timeoutMs: 10_000,
    }).catch(() => undefined);
  }
  const afterTabs = await listTabCount();
  const leaked = Math.max(0, afterTabs.nonUi - beforeTabs.nonUi);
  return {
    ok: boosts.ok && watcher.ok && leaked === 0,
    boosts,
    watcher,
    tabHygiene: {
      beforeTotal: beforeTabs.total,
      beforeNonUi: beforeTabs.nonUi,
      afterTotal: afterTabs.total,
      afterNonUi: afterTabs.nonUi,
      leakedTabs: leaked,
    },
  };
}
