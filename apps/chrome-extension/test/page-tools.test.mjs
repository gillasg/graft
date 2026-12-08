import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

async function load(entry) {
  const directory = await mkdtemp(fileURLToPath(new URL("./.page-tools-", import.meta.url)));
  const outfile = join(directory, "bundle.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("only Graft's own relay on a web page becomes a notification event, address from the tab", async () => {
  const { notificationData } = await load("../src/page-tools/web-notifications-worker.ts");
  const message = { kind: "graft.native.web-notification", title: "Hi", body: "b", via: "page" };
  const tab = { url: "https://app.slack.com/client" };
  assert.deepEqual(notificationData(message, { id: "me", tab }, "me"), {
    url: "https://app.slack.com/client",
    via: "page",
    title: "Hi",
    body: "b",
    tag: "",
  });
  assert.equal(notificationData(message, { id: "other", tab }, "me"), undefined);
  assert.equal(
    notificationData(message, { id: "me", tab: { url: "chrome://x" } }, "me"),
    undefined,
  );
  assert.equal(notificationData({ kind: "x" }, { id: "me", tab }, "me"), undefined);
});

test("area crops convert CSS pixels to device pixels and stay inside the shot", async () => {
  const { cropBox } = await load("../src/page-tools/area-select.ts");
  assert.deepEqual(
    cropBox({ x: 10, y: 20, width: 100, height: 50, ratio: 2 }, { width: 2000, height: 1000 }),
    {
      sx: 20,
      sy: 40,
      sw: 200,
      sh: 100,
    },
  );
  assert.deepEqual(
    cropBox({ x: 900, y: 0, width: 300, height: 10, ratio: 1 }, { width: 1000, height: 500 }).sw,
    100,
  );
});

test("a React pick reads as component chain, source and props", async () => {
  const { reactPickText } = await load(
    "../../../browser/packages/engine/src/native-browser-fiber-pick.ts",
  );
  const text = reactPickText({
    url: "https://app.test/",
    title: "App",
    selector: "#save",
    tag: "button",
    text: "Save",
    react: true,
    components: [
      { name: "SaveButton", file: "src/SaveButton.tsx", line: 12, props: { variant: "primary" } },
      { name: "Toolbar", props: {} },
    ],
  });
  assert.match(text, /Component <SaveButton> \(src\/SaveButton\.tsx:12\)/);
  assert.match(text, /props: \{"variant":"primary"\}/);
  assert.match(text, /inside <Toolbar>/);
  assert.match(text, /Element: #save "Save"/);
});
