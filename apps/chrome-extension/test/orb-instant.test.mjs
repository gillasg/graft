import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const app = fileURLToPath(new URL("../", import.meta.url));

async function load() {
  const directory = await mkdtemp(join(tmpdir(), "graft-orb-instant-"));
  const outfile = join(directory, "bundle.mjs");
  await build({
    entryPoints: [join(app, "src/orb/orb-instant.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const module = await import(pathToFileURL(outfile).href);
  await rm(directory, { recursive: true, force: true });
  return module;
}

const labels = (chips) => chips.map((chip) => chip.label);

test("a text selection gets the reading verbs", async () => {
  const { instantChips } = await load();
  assert.deepEqual(labels(instantChips("text")), [
    "Summarize",
    "Translate",
    "Rewrite in place",
    "Search image",
  ]);
  assert.deepEqual(labels(instantChips(undefined)), labels(instantChips("text")));
});

test("code gets Copy code first, and an image only Search image", async () => {
  const { instantChips } = await load();
  assert.equal(instantChips("code")[0].label, "Copy code");
  assert.ok(instantChips("code").some((chip) => chip.action === "copy-code"));
  assert.deepEqual(labels(instantChips("image")), ["Search image"]);
  for (const chips of [instantChips("text"), instantChips("code"), instantChips("image")])
    for (const chip of chips)
      assert.ok(
        ["summarize", "translate", "rewrite", "copy-code", "search-image"].includes(chip.action),
      );
});
