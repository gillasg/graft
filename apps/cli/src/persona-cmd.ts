// graft persona: named agent identities. Each has its own form profile and saved logins; the
// active one is what fills, sign-ins and new chats use. No payment details live in a persona.

import {
  browserkitHome,
  createPersona,
  deletePersona,
  readPersonas,
  usePersona,
  type PersonaBook,
} from "@browserkit/tools/host";
import { flag, has, type Args } from "browserkit/dist/args.js";
import { printJson } from "browserkit/dist/output.js";
import type { Command } from "browserkit/dist/usage.js";

const VERBS: Record<string, (home: string, name: string, label?: string) => Promise<PersonaBook>> =
  {
    create: createPersona,
    use: usePersona,
    delete: deletePersona,
  };

export function personaCommand(home: () => string = browserkitHome): Command {
  return {
    name: "persona",
    group: "Graft",
    summary: "isolated agent identities: list, create, use, delete",
    help: `Usage: graft persona [list] [--json]
       graft persona create <name> [--label "Work"]
       graft persona use <name>
       graft persona delete <name>

A persona (personal, research, work) keeps its own form profile and saved logins, so a fill or
sign-in under one never sees another's. "default" is the profile you had before personas. No
payment cards or billing details are kept in a persona.`,
    run: (args) => run(home(), args),
  };
}

async function run(home: string, args: Args): Promise<number> {
  const [verb = "list", name] = args.positional;
  const action = VERBS[verb];
  if (verb !== "list" && (!action || !name))
    throw new Error("Usage: graft persona list|create|use|delete <name>");
  const book =
    action && name ? await action(home, name, flag(args, "label")) : await readPersonas(home);
  if (has(args, "json")) {
    printJson(book);
    return 0;
  }
  for (const persona of book.personas)
    process.stdout.write(
      `${persona.name === book.active ? "*" : " "} ${persona.name}${persona.label ? `\t${persona.label}` : ""}\n`,
    );
  return 0;
}
