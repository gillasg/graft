import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { flag, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import { install, linkSkill } from "./install.js";

// `graft skill install [<folder>]`: links a skill folder (one with a SKILL.md) where agents look
// for skills: ~/.agents/skills/<name>, and ~/.claude/skills/<name> pointing at that shared copy.
// With no folder it installs the Graft skill, as `graft install` does. The skill's name comes from
// its SKILL.md front matter, else the folder's name, else --name.

export class UsageError extends Error {
  readonly usage = true;
}

const USAGE = "Usage: graft skill install [<folder>] [--name <name>]";

/** The skill's name: --name, the SKILL.md `name:` line, or the folder's own name. */
export function skillName(folder: string, wanted?: string): string {
  const fromFile = /^---[\s\S]*?^name:\s*([\w.-]+)\s*$/m.exec(
    readFileSync(join(folder, "SKILL.md"), "utf8"),
  )?.[1];
  const name = (wanted ?? fromFile ?? basename(folder)).trim();
  if (!/^[\w.-]{1,64}$/.test(name) || name === "." || name === "..")
    throw new UsageError(`Invalid skill name '${name}'. ${USAGE}`);
  return name;
}

export async function installSkill(
  folder: string,
  options: { name?: string; home?: string } = {},
): Promise<{ name: string; linked: string[] }> {
  const source = resolve(folder);
  if (!existsSync(join(source, "SKILL.md")))
    throw new UsageError(`${source} has no SKILL.md. ${USAGE}`);
  const name = skillName(source, options.name);
  const home = options.home ?? homedir();
  const shared = join(home, ".agents", "skills");
  const linked = [
    await linkSkill(shared, source, name),
    await linkSkill(join(home, ".claude", "skills"), join(shared, name), name),
  ].filter((path): path is string => Boolean(path));
  return { name, linked };
}

export function skillCommand(): Command {
  return {
    name: "skill",
    group: "Graft",
    summary: "install a skill where agents look for skills",
    help: `${USAGE}

Links the folder (it must hold a SKILL.md) into ~/.agents/skills/<name> and ~/.claude/skills/<name>,
so agents started from now on see it. With no folder, installs the Graft skill (graft install).
Prints each linked path to stdout.`,
    run: (args: Args) => runSkill(args),
  };
}

async function runSkill(args: Args): Promise<number> {
  const [action, folder, ...extra] = args.positional;
  if (action !== "install" || extra.length) throw new UsageError(USAGE);
  if (!folder) return install();
  const name = flag(args, "name");
  const result = await installSkill(folder, name ? { name: String(name) } : {});
  for (const path of result.linked) process.stdout.write(`${path}\n`);
  process.stderr.write(`Installed the ${result.name} skill. Agents started from now on see it.\n`);
  return 0;
}
