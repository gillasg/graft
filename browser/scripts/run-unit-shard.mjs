// Runs one shard of the browser unit lane. The lane is the same set of suites as `test`, split
// across two runners: the engine suite (the long one) deals its files longest-first onto both
// shards, and each package suite rides with the shard it balances. `--shard=<index>/<total>`
// (1-indexed) selects a shard; without it every suite runs here, like `test`.
// Usage: node scripts/run-unit-shard.mjs [--shard=<index>/<total>]
import { globSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseShard, selectShard } from "./test-shard.mjs";

const browser = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = resolve(browser, "packages/engine");

// The engine suite is one command in `package.json`, so its files are dealt here. Equal weight:
// the measure is file count, which is what a concurrency-8 run consumes.
export const ENGINE_TEST = ["pnpm", "test:engine"];
const ENGINE_WEIGHT = () => 1;

// Package suites ride whole, because each builds or starts its own fixture once; splitting one
// would pay that cost twice. Placement follows the measured leanness: the site-mapper build is
// the biggest, the remaining suites are small, and the browser fast files live with them.
export const SUITES = [
  { shard: 1, argv: ["pnpm", "test:site-mapper"] },
  { shard: 2, argv: ["pnpm", "--filter", "@browserkit/credentials", "test"] },
  { shard: 2, argv: ["pnpm", "test:crawl"] },
  { shard: 2, argv: ["pnpm", "test:workflows"] },
  { shard: 2, argv: ["pnpm", "test:boosts"] },
  { shard: 2, argv: ["node", "scripts/run-tests.mjs", "test/*.test.mjs"] },
];

function run(argv, cwd) {
  const done = spawnSync(argv[0], argv.slice(1), { cwd, stdio: "inherit" });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

function main() {
  let shard;
  try {
    shard = parseShard(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  const engineFiles = globSync("test/*.test.mjs", { cwd: engine });
  const mine = selectShard(engineFiles, shard, ENGINE_WEIGHT);
  run([process.execPath, "--test", "--test-concurrency=8", ...mine], engine);
  for (const suite of SUITES) {
    if (shard && suite.shard !== shard.index) continue;
    run(suite.argv, browser);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
