// graft remix: mini-apps made of saved abilities (see @browserkit/site-mapper remixes.ts).

import {
  REMIX_PATTERNS,
  forgetRemix,
  listRemixes,
  runRemix,
  saveRemix,
  type RemixPart,
  type RemixPattern,
} from "@browserkit/site-mapper";
import { flag, has, type Args } from "browserkit/dist/args.js";
import { printJson } from "browserkit/dist/output.js";
import type { Command } from "browserkit/dist/usage.js";

export function remixCommand(): Command {
  return {
    name: "remix",
    group: "Graft",
    summary: "mini-apps that combine saved abilities: list, run, create, forget",
    help: `Usage: graft remix [list] [--json]
       graft remix run <name> [--json]
       graft remix create <name> <${REMIX_PATTERNS.join("|")}> <site>/<ability>...
                    [--parts '<json>'] [--boost <name>] [--schedule "daily 09:00"]
       graft remix forget <name>

A remix runs several saved abilities and combines their answers: aggregate puts rows together,
compare shows them side by side, status prints one ok/failing line each, action runs them in
order and stops at the first failure, digest writes a short summary (for a schedule). Only an
action remix may run abilities that change things. --parts takes [{site, ability, args, label}]
for abilities that need inputs. --boost names a saved boost that shows the answer on the page.`,
    run: (args) => dispatch(args),
  };
}

async function dispatch(args: Args): Promise<number> {
  const [verb = "list", name, pattern, ...rest] = args.positional;
  if (verb === "list") return list(has(args, "json"));
  if (!name) throw new Error("Usage: graft remix run|create|forget <name>");
  if (verb === "run") return run(name, has(args, "json"));
  if (verb === "forget") {
    const removed = await forgetRemix(name);
    process.stdout.write(removed ? `forgot ${name}\n` : `no remix ${name}\n`);
    return removed ? 0 : 1;
  }
  if (verb !== "create")
    throw new Error(`Unknown: graft remix ${verb} (list, run, create, forget)`);
  return create(name, pattern, rest, args);
}

async function list(json: boolean): Promise<number> {
  const remixes = await listRemixes();
  if (json) printJson(remixes);
  else if (!remixes.length) process.stdout.write("No remixes yet: graft remix create --help\n");
  else
    for (const remix of remixes)
      process.stdout.write(
        `${remix.name}\t${remix.pattern}\t${remix.parts.map((part) => `${part.site}/${part.ability}`).join(", ")}\n`,
      );
  return 0;
}

async function run(name: string, json: boolean): Promise<number> {
  const result = await runRemix(name);
  const failed = result.parts.some((part) => !part.ok);
  if (json) printJson(result);
  else
    process.stdout.write(
      (typeof result.view === "string" ? result.view : JSON.stringify(result.view, null, 2)) + "\n",
    );
  return failed ? 1 : 0;
}

async function create(
  name: string,
  pattern: string | undefined,
  words: string[],
  args: Args,
): Promise<number> {
  if (!REMIX_PATTERNS.includes(pattern as RemixPattern))
    throw new Error(`INVALID_INPUT: pattern is one of ${REMIX_PATTERNS.join(", ")}`);
  const given = flag(args, "parts");
  const parts: RemixPart[] = [
    ...words.map(partOf),
    ...(given ? (JSON.parse(given) as RemixPart[]) : []),
  ];
  const boost = flag(args, "boost");
  const schedule = flag(args, "schedule");
  const remix = await saveRemix({
    name,
    pattern: pattern as RemixPattern,
    parts,
    ...(boost ? { boost } : {}),
    ...(schedule ? { schedule } : {}),
  });
  process.stdout.write(`saved remix ${remix.name} (${remix.parts.length} abilities)\n`);
  return 0;
}

function partOf(word: string): RemixPart {
  const at = word.lastIndexOf("/");
  if (at <= 0 || at === word.length - 1)
    throw new Error(`INVALID_INPUT: "${word}": write each part as <site>/<ability>`);
  return { site: word.slice(0, at), ability: word.slice(at + 1) };
}
