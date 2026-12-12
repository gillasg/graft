// An update must replace the files Chrome loads: new files in, changed files rewritten, and files
// the new build dropped removed, whether or not Chrome is connected at the time.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { copyToStableFolder } from "../scripts/extension-folder.mjs";

test("the loaded folder becomes exactly the new build", () => {
  const root = mkdtempSync(join(tmpdir(), "ext-folder-"));
  const build = join(root, "build");
  const loaded = join(root, "loaded");
  mkdirSync(join(build, "chunks"), { recursive: true });
  writeFileSync(join(build, "manifest.json"), '{"version":"2"}');
  writeFileSync(join(build, "chunks", "new.js"), "new");
  mkdirSync(join(loaded, "chunks"), { recursive: true });
  mkdirSync(join(loaded, "_metadata"), { recursive: true });
  writeFileSync(join(loaded, "manifest.json"), '{"version":"1"}');
  writeFileSync(join(loaded, "chunks", "old.js"), "old");
  writeFileSync(join(loaded, "stale.js"), "stale");
  copyToStableFolder(build, loaded);
  assert.equal(readFileSync(join(loaded, "manifest.json"), "utf8"), '{"version":"2"}');
  assert.equal(readFileSync(join(loaded, "chunks", "new.js"), "utf8"), "new");
  assert.equal(existsSync(join(loaded, "chunks", "old.js")), false);
  assert.equal(existsSync(join(loaded, "stale.js")), false);
  assert.equal(existsSync(join(loaded, "_metadata")), true);
});

test("setup copies the new build before it checks whether Chrome is connected", () => {
  const setup = readFileSync(new URL("../../../scripts/setup.mjs", import.meta.url), "utf8");
  const copy = setup.indexOf("copyToStableFolder(nativeDist, extension);");
  const connected = setup.indexOf("if ((await extensionConnected()) &&");
  assert.ok(copy > 0 && connected > copy);
});

test("the native-host installer also copies the new build into the stable folder", () => {
  // install.mjs is runnable on its own (node apps/native-host/scripts/install.mjs): writing
  // only native-dist left the Chrome-loaded stable folder on the old build, and the
  // extension's build-mismatch self-reload fired for a build it could never reach.
  const install = readFileSync(new URL("../scripts/install.mjs", import.meta.url), "utf8");
  const copy = install.indexOf("copyToStableFolder(nativeDist, extension)");
  const service = install.indexOf("await installService()");
  assert.ok(copy > 0 && service > copy, "the stable copy lands before the service (re)starts");
  assert.match(install, /copiedExtension \? extension : dirname\(extensionManifest\)/);
});
