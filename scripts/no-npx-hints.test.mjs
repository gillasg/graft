// No message, page or doc may tell anyone to run an unregistered npm package: `npx browserkit`
// and `npx browser-crawl` are names anyone could publish, and an agent with a shell would run them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set(["node_modules", "dist", "build", ".git", "coverage"]);
const TEXT = /\.(ts|tsx|mjs|js|md|html|json)$/;
const HINT = /npx\s+(-y\s+)?(browserkit|browser-crawl|site-to-api)\b/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEXT.test(name)) yield path;
  }
}

test("no source file suggests npx browserkit, browser-crawl or site-to-api", () => {
  const found = [];
  for (const dir of ["apps", "packages", "browser", "skills", "README.md"]) {
    const start = join(root, dir);
    const list = statSync(start).isDirectory() ? files(start) : [start];
    for (const path of list) {
      if (path.endsWith("no-npx-hints.test.mjs")) continue;
      if (HINT.test(readFileSync(path, "utf8"))) found.push(relative(root, path));
    }
  }
  assert.deepEqual(found, []);
});
