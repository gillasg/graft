// Deterministic test sharding: `--shard=<index>/<total>` (1-indexed). Files are dealt longest
// first onto the lightest shard, so the shards of one run are disjoint, together cover every
// file, and finish near the same time. Every total-th dealing left one shard with both slow files.
import { readFileSync } from "node:fs";

const WEIGHTS = JSON.parse(readFileSync(new URL("./test-weights.json", import.meta.url), "utf8"));
// A file with no measurement still gets a size: about one average browser file, so a new test
// never lands alone on a shard that already looks full.
const DEFAULT_COST = 8;

function cost(file) {
  const normalized = file.split(/[\\/]/).join("/");
  return WEIGHTS[normalized] ?? WEIGHTS[normalized.split("/").pop()] ?? DEFAULT_COST;
}

export function parseShard(argv) {
  const arg = argv.find((a) => a.startsWith("--shard"));
  if (arg === undefined) return null;
  const match = /^--shard=(\d+)\/(\d+)$/.exec(arg);
  const index = match ? Number(match[1]) : NaN;
  const total = match ? Number(match[2]) : NaN;
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(total) ||
    total < 1 ||
    index < 1 ||
    index > total
  ) {
    throw new Error(`invalid ${arg}: expected --shard=<index>/<total> with 1 <= index <= total`);
  }
  return { index, total };
}

export function selectShard(files, shard, costOf = cost) {
  const sorted = [...files].sort();
  if (!shard) return sorted;
  const loads = Array.from({ length: shard.total }, () => 0);
  const byCost = [...sorted].sort((a, b) => costOf(b) - costOf(a) || (a < b ? -1 : 1));
  const mine = new Set();
  for (const file of byCost) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += costOf(file);
    if (lightest === shard.index - 1) mine.add(file);
  }
  return sorted.filter((file) => mine.has(file));
}
