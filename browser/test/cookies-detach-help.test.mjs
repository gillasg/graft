// The dogfood fix: the cookie help tells the truth about sealed values, raw export goes to a
// private file only, and session detach is documented.
import test from "node:test";
import assert from "node:assert/strict";
import { commandHelp } from "../apps/bridge/dist/usage.js";
import { cookiesCommand } from "../apps/bridge/dist/commands/cookies.js";
import { sessionCommand } from "../apps/bridge/dist/commands/site-keep.js";
import { parseArgs } from "../apps/bridge/dist/args.js";

test("cookies --help says export seals values and how a person gets the real ones", () => {
  const help = commandHelp(cookiesCommand);
  assert.match(help, /graft-sealed/);
  assert.match(help, /--raw --out <file>/);
  assert.match(help, /mode 0600/);
  assert.match(help, /--raw without --out is refused/);
  assert.doesNotMatch(help, /every cookie with its value \(HttpOnly too\) as JSON/);
});

test("session --help documents detach, its reload switch and the metadata-only --json", () => {
  const help = commandHelp(sessionCommand);
  assert.match(help, /session detach --domain <host> --out <file>/);
  assert.match(help, /--reload/);
  assert.match(help, /only then clears Chrome's local/);
  assert.match(help, /never their values/);
  assert.match(help, /never calls the site's logout endpoint/);
});

test("raw and reload parse as booleans, not values", () => {
  const args = parseArgs(["export", "--domain", "example.com", "--raw", "--out", "/tmp/x.json"]);
  assert.equal(args.flags.raw, true);
  assert.equal(args.flags.out, "/tmp/x.json");
  assert.equal(parseArgs(["detach", "--reload"]).flags.reload, true);
});

test("writePrivate writes 0600 atomically and leaves no temp file on failure", async () => {
  const { mkdtempSync, readFileSync, readdirSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writePrivate } = await import("../apps/bridge/dist/private-file.js");
  const dir = mkdtempSync(join(tmpdir(), "private-file-"));
  const path = join(dir, "cookies.json");
  writePrivate(path, "one");
  writePrivate(path, "two");
  assert.equal(readFileSync(path, "utf8"), "two");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => writePrivate(join(dir, "missing", "x.json"), "x"));
  assert.deepEqual(readdirSync(dir), ["cookies.json"]);
});
