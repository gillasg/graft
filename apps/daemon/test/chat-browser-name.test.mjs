import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chatBrowserName } from "../dist/core-browsers.js";

// A chat typed into a browser's cursor box has no pin, and with several browsers connected
// browserOf() cannot pick one. Its cells run where its tabs are, so its saved logins must go
// to that browser's named profile, not "default".
test("an unpinned chat takes the name of the browser its tabs are in", async () => {
  const dir = await mkdtemp(join(tmpdir(), "graft-names-"));
  await writeFile(join(dir, "browser-names.json"), JSON.stringify({ "id-eval": "eval" }));
  const control = { browserOf: () => undefined, codeBrowserOf: () => "id-eval" };
  assert.equal(await chatBrowserName(dir, control, "chat-1"), "eval");
});

test("a pinned chat keeps its pin when no tab says otherwise", async () => {
  const dir = await mkdtemp(join(tmpdir(), "graft-names-"));
  await writeFile(join(dir, "browser-names.json"), JSON.stringify({ "id-a": "work" }));
  const control = { browserOf: () => "id-a", codeBrowserOf: () => undefined };
  assert.equal(await chatBrowserName(dir, control, "chat-1"), "work");
});
