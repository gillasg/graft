import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

// Batch 5: after a daemon restart with a new build, the eval Chrome (extension started with
// --load-extension) reloaded itself, Chrome unloaded it for good, and the browser stayed offline
// until Chrome was restarted. Such a profile must stop reloading itself after the first time.
async function load() {
  const directory = await mkdtemp(join(tmpdir(), "graft-self-reload-"));
  const outfile = join(directory, "self-reload.mjs");
  await build({
    entryPoints: [
      new URL("../src/self-reload.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"),
    ],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  return import(pathToFileURL(outfile).href);
}

function memory() {
  const items = new Map();
  return {
    items,
    get: async (key) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    remove: async (key) => {
      items.delete(key);
    },
  };
}

test("a reload Chrome honours keeps self-reload on", async () => {
  const { mayReloadForBuild, noteWorkerStart } = await load();
  const storage = memory();
  const t = 1_000_000_000;
  assert.equal(await mayReloadForBuild(storage, t), true);
  await noteWorkerStart(storage, t + 2_000);
  // Eleven minutes later a newer build may reload again.
  assert.equal(await mayReloadForBuild(storage, t + 11 * 60_000), true);
});

test("a reload that only came back with a Chrome restart turns self-reload off", async () => {
  const { mayReloadForBuild, noteWorkerStart, RELOAD_BROKEN_KEY } = await load();
  const storage = memory();
  const t = 1_000_000_000;
  assert.equal(await mayReloadForBuild(storage, t), true);
  await noteWorkerStart(storage, t + 4 * 60_000);
  assert.equal(storage.items.get(RELOAD_BROKEN_KEY), true);
  assert.equal(await mayReloadForBuild(storage, t + 60 * 60_000), false);
});

test("at most one self-reload per ten minutes", async () => {
  const { mayReloadForBuild } = await load();
  const storage = memory();
  const t = 1_000_000_000;
  assert.equal(await mayReloadForBuild(storage, t), true);
  assert.equal(await mayReloadForBuild(storage, t + 60_000), false);
});

test("one mismatched build triggers one reload, not one every ten minutes forever", async () => {
  const { mayReloadForBuild, noteWorkerStart } = await load();
  const storage = memory();
  const t = 1_000_000_000;
  assert.equal(await mayReloadForBuild(storage, t, "build-2"), true);
  // The reload is honoured (worker back in seconds) but the loaded folder still holds the old
  // build, so the daemon keeps reporting build-2: no second reload for the same build.
  await noteWorkerStart(storage, t + 2_000);
  assert.equal(await mayReloadForBuild(storage, t + 11 * 60_000, "build-2"), false);
  assert.equal(await mayReloadForBuild(storage, t + 60 * 60_000, "build-2"), false);
  // A different, later build may still reload once.
  assert.equal(await mayReloadForBuild(storage, t + 60 * 60_000, "build-3"), true);
});

test("a worker start with no reload asked leaves the setting alone", async () => {
  const { noteWorkerStart, RELOAD_BROKEN_KEY } = await load();
  const storage = memory();
  await noteWorkerStart(storage, 5);
  assert.equal(storage.items.has(RELOAD_BROKEN_KEY), false);
});
