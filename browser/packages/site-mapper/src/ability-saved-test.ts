// Offline regression tests from saved captures (saved-replay.ts), run by `graft abilities test`.
// A site keeps them beside its abilities as `saved/<ability>.json`:
//   { "http": [{ "name", "inputs", "exchanges", "expect" }], "dom": [{ "name", "html", "aria", "expect" }] }
// An HTTP case runs the ability's node script way with an offline fetch that answers only from
// the recording; a DOM case runs the page way's extractor source over the saved HTML. Nothing
// reaches the network. A way with no offline runner, or a truncated or masked body, is
// `not_checked`, never `passed`.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ability, AbilityWay } from "./abilities.js";
import { siteDir } from "./registry.js";
import {
  testSavedDom,
  testSavedHttp,
  type SavedExchange,
  type SavedResult,
} from "./saved-replay.js";

export interface SavedCaptures {
  http?: {
    name?: string;
    inputs?: Record<string, unknown>;
    exchanges: SavedExchange[];
    expect: unknown;
  }[];
  dom?: { name?: string; html: string; aria?: unknown; expect: unknown }[];
}

type Run = (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
  ...args: string[]
) => Run;

export function savedCapturesPath(site: string, name: string): string {
  return join(siteDir(site), "saved", `${name.replace(/[^\w.-]/g, "_")}.json`);
}

export async function readSavedCaptures(
  site: string,
  name: string,
): Promise<SavedCaptures | undefined> {
  try {
    return JSON.parse(await readFile(savedCapturesPath(site, name), "utf8")) as SavedCaptures;
  } catch {
    return undefined;
  }
}

function nodeScript(ways: readonly AbilityWay[]): string | undefined {
  const way = ways.find((item) => item.kind === "script" && item.runtime === "node");
  return way?.kind === "script" ? way.code : undefined;
}

function extractorSource(ways: readonly AbilityWay[]): string | undefined {
  const way = ways.find((item) => item.kind === "page" && typeof item.extractor === "string");
  return way?.kind === "page" ? (way.extractor as string) : undefined;
}

const notChecked = (name: string, reason: string): SavedResult => ({
  name,
  status: "not_checked",
  reason,
});

/** Runs every saved capture of one ability offline. */
export async function testSavedCaptures(
  ability: Ability,
  captures: SavedCaptures,
): Promise<SavedResult[]> {
  const ways = ability.ways ?? [];
  const results: SavedResult[] = [];
  const script = nodeScript(ways);
  for (const [index, item] of (captures.http ?? []).entries()) {
    const name = item.name ?? `http ${index + 1}`;
    if (!script) results.push(notChecked(name, "no node script way to replay into"));
    else {
      const body = new AsyncFunction("fetch", "inputs", script);
      const inputs = item.inputs ?? {};
      results.push(await testSavedHttp({ ...item, name, run: (fetch) => body(fetch, inputs) }));
    }
  }
  const extractor = extractorSource(ways);
  for (const [index, item] of (captures.dom ?? []).entries()) {
    const name = item.name ?? `dom ${index + 1}`;
    if (!extractor) results.push(notChecked(name, "no page extractor to run"));
    else {
      const extract = new AsyncFunction("html", "aria", extractor);
      results.push(
        await testSavedDom({ ...item, name, extract: (html, aria) => extract(html, aria) }),
      );
    }
  }
  return results;
}
