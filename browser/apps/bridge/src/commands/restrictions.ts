import {
  applyRestrictionOverrides,
  parseRestrictionOverrides,
  restrictionStatus,
  saveRestrictionOverrides,
  type RestrictionOverrides,
  type VolumeCapValues,
} from "@browserkit/tools/site-to-api";
import { flag, has, type Args } from "../args.js";
import { out, printJson } from "../output.js";
import type { Command } from "../usage.js";

// #1/#2/#3: show what is slowing a site and lift it when the user asks. Overrides are saved
// beside the site's model, so the daemon and this CLI share them.

function numberFlag(args: Args, name: string): number | undefined {
  const raw = flag(args, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`--${name} must be a number`);
  return value;
}

function volumeOf(args: Args): RestrictionOverrides["volumeCap"] {
  const direct = flag(args, "volume");
  if (direct === "off" || direct === "reset") return direct;
  if (direct) {
    const value = JSON.parse(direct) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("--volume is off, reset or a JSON object");
    return value as VolumeCapValues;
  }
  const values: VolumeCapValues = {};
  const reads = numberFlag(args, "reads-per-minute");
  const writes = numberFlag(args, "writes-per-second");
  const lanes = numberFlag(args, "lanes");
  if (reads !== undefined) values.readsPerMinute = reads;
  if (writes !== undefined) values.writesPerSecond = writes;
  if (lanes !== undefined) values.lanes = lanes;
  return Object.keys(values).length ? values : undefined;
}

function overridesOf(args: Args): RestrictionOverrides | undefined {
  const volumeCap = volumeOf(args);
  const perSecond = numberFlag(args, "per-second");
  const burst = numberFlag(args, "burst");
  return parseRestrictionOverrides({
    unpauseApi: has(args, "unpause-api"),
    volumeCap,
    pace: has(args, "pace-reset")
      ? "reset"
      : perSecond !== undefined || burst !== undefined
        ? { perSecond, burst }
        : undefined,
    clear429: has(args, "clear-429"),
  });
}

function printStatus(status: Record<string, unknown>): void {
  const api = status.api as { paused?: boolean; plainEnglish?: string };
  const volume = status.volumeCap as { plainEnglish?: string };
  const pacing = status.pacing as { plainEnglish?: string };
  out(`site: ${String(status.site)}`);
  out(`API: ${api.plainEnglish ?? ""}`);
  out(`Volume cap: ${volume.plainEnglish ?? ""}`);
  out(`Pacing: ${pacing.plainEnglish ?? ""}`);
  out(`Paused: ${api.paused === true ? "yes" : "no"}`);
}

async function restrictions(args: Args): Promise<number> {
  const site = args.positional[0];
  if (!site) throw new Error("Usage: browserkit restrictions <site> [flags]");
  const overrides = overridesOf(args);
  if (overrides) {
    const applied = applyRestrictionOverrides(site, overrides);
    await saveRestrictionOverrides(site, overrides);
    for (const line of applied) out(`changed: ${line}`);
  }
  const status = await restrictionStatus(site);
  if (has(args, "json")) printJson(status);
  else printStatus(status);
  return 0;
}

export const restrictionsCommand: Command = {
  name: "restrictions",
  group: "Use a site",
  summary: "show or lift the API pause, volume cap, pace and 429 slowdown",
  help: `Usage: browserkit restrictions <site> [flags]

With no flags, shows what is slowing the site now. Flags lift a protection the user asked to lift:
  --unpause-api             end the 24-hour API pause after a bot check (a new check pauses again)
  --volume off|reset|json   remove, restore, or set the human volume cap
  --reads-per-minute n      raise the read cap
  --writes-per-second n     raise the write cap
  --lanes n                 allow more parallel lanes
  --per-second n --burst n  set a faster API pace
  --pace-reset              restore the site's own pace
  --clear-429               end the 10-minute 429 slowdown now
  --json                    the full status as JSON

Overrides are saved beside the site's model, so the daemon and every CLI share them. Another
call can pass the same fields once as \`restrictions\` without saving them.`,
  run: restrictions,
};
