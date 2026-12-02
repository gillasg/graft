// The user's say over the politeness restrictions. #1 (a 24-hour API pause after a bot check),
// #2 (the human volume cap) and #3 (API pacing and the 10-minute 429 slowdown) are protections,
// not permissions: a user can lift any of them from chat or the CLI, and the next tool answer
// says so in plain English. Overrides live beside the site's model, so the daemon and a CLI
// share them.

import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { clearBreaker, getBreakerState } from "./circuit-breaker.js";
import { humanBudget } from "./human-budget.js";
import { clearPacePenalty, paceStatus, resetSitePace, setPace } from "./pace.js";
import { siteDir, siteName, writeAtomic } from "./registry.js";
import { noteRestriction } from "./restriction-notice.js";

export interface VolumeCapValues {
  readsPerMinute?: number;
  writesPerSecond?: number;
  lanes?: number;
}

export type VolumeCapOverride = VolumeCapValues | "off" | "reset";

export interface PaceValues {
  perSecond?: number;
  burst?: number;
}

export type PaceOverride = PaceValues | "reset";

export interface RestrictionOverrides {
  /** Lift the current 24-hour API pause; a later bot check trips it again. */
  unpauseApi?: boolean;
  /** Raise, remove ("off") or restore ("reset") the human volume cap. */
  volumeCap?: VolumeCapOverride;
  /** Set a faster pace or restore the site's own ("reset"). */
  pace?: PaceOverride;
  /** End the 10-minute 429 slowdown now. */
  clear429?: boolean;
}

interface SavedRestrictions {
  version: 1;
  unpauseRequestedAt?: string;
  volumeCap?: VolumeCapValues | "off";
  pace?: PaceValues;
}

const FILE = "restrictions.json";
const MIN_PACE = 0.1;
const MAX_PACE = 50;

/** The `restrictions` field the tools and MCP expose on any site call. */
export const RESTRICTION_PARAMETER_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    'Lift a politeness restriction the user asked to override: unpauseApi (the 24-hour API pause), volumeCap ("off", "reset" or {readsPerMinute, writesPerSecond, lanes}), pace ("reset" or {perSecond, burst}), clear429 (the 10-minute slowdown).',
  properties: {
    unpauseApi: { type: "boolean" },
    volumeCap: {
      oneOf: [
        { type: "string", enum: ["off", "reset"] },
        { type: "object", description: "{readsPerMinute, writesPerSecond, lanes}" },
      ],
    },
    pace: {
      oneOf: [
        { type: "string", enum: ["reset"] },
        { type: "object", description: "{perSecond, burst}" },
      ],
    },
    clear429: { type: "boolean" },
  },
  additionalProperties: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function numberIn(value: unknown, min: number, max: number, integer: boolean): number {
  const number = Number(value);
  if (
    !Number.isFinite(number) ||
    number < min ||
    number > max ||
    (integer && !Number.isInteger(number))
  )
    throw new Error(`INVALID_INPUT: ${String(value)} is outside ${min}..${max}`);
  return number;
}

function volumeValues(value: Record<string, unknown>): VolumeCapValues {
  const out: VolumeCapValues = {};
  if (value.readsPerMinute !== undefined)
    out.readsPerMinute = numberIn(value.readsPerMinute, 1, 100_000, true);
  if (value.writesPerSecond !== undefined)
    out.writesPerSecond = numberIn(value.writesPerSecond, 1, 1000, false);
  if (value.lanes !== undefined) out.lanes = numberIn(value.lanes, 1, 64, true);
  return out;
}

function paceValues(value: Record<string, unknown>): PaceValues {
  const out: PaceValues = {};
  if (value.perSecond !== undefined)
    out.perSecond = numberIn(value.perSecond, MIN_PACE, MAX_PACE, false);
  if (value.burst !== undefined) out.burst = numberIn(value.burst, 1, 100, true);
  return out;
}

/** A clean override object from a tool's JSON, or undefined when it names nothing. */
export function parseRestrictionOverrides(value: unknown): RestrictionOverrides | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new Error("INVALID_INPUT: restrictions must be an object");
  const out: RestrictionOverrides = {};
  if (value.unpauseApi === true) out.unpauseApi = true;
  if (value.clear429 === true) out.clear429 = true;
  const volume = asVolumeOverride(value.volumeCap);
  if (volume !== undefined) out.volumeCap = volume;
  const pace = asPaceOverride(value.pace);
  if (pace !== undefined) out.pace = pace;
  return Object.keys(out).length ? out : undefined;
}

function asVolumeOverride(value: unknown): VolumeCapOverride | undefined {
  if (value === undefined) return undefined;
  if (value === "off" || value === "reset") return value;
  if (isRecord(value)) return volumeValues(value);
  throw new Error('INVALID_INPUT: volumeCap is "off", "reset" or an object');
}

function asPaceOverride(value: unknown): PaceOverride | undefined {
  if (value === undefined) return undefined;
  if (value === "reset") return value;
  if (isRecord(value)) return paceValues(value);
  throw new Error('INVALID_INPUT: pace is "reset" or an object');
}

function applyVolumeCap(
  site: string,
  override: VolumeCapOverride,
  account: string,
  applied: string[],
): void {
  if (override === "off") {
    humanBudget.setBypass(site, true, account);
    applied.push("volumeCap: off");
    noteOverride(site, "VOLUME_CAP_OFF", "volume-cap", "The human volume cap on this site is off.");
    return;
  }
  if (override === "reset") {
    humanBudget.resetCaps(site, account);
    applied.push("volumeCap: reset");
    noteOverride(site, "VOLUME_CAP_RESET", "volume-cap", "The human volume cap is back to normal.");
    return;
  }
  const caps = humanBudget.setCaps(site, override, account);
  applied.push(
    `volumeCap: ${caps.readsPerMinute}/min, ${caps.writesPerSecond}/s, ${caps.lanes} lanes`,
  );
  noteOverride(
    site,
    "VOLUME_CAP_SET",
    "volume-cap",
    `The human volume cap is now ${caps.readsPerMinute} reads a minute, ${caps.writesPerSecond} writes a second and ${caps.lanes} lanes.`,
  );
}

function applyPace(site: string, override: PaceOverride, applied: string[]): void {
  if (override === "reset") {
    resetSitePace(site);
    applied.push("pace: reset");
    noteOverride(
      site,
      "PACING_RESET",
      "api-pacing",
      "API calls are back to the site's usual pace.",
    );
    return;
  }
  const pace = setPace(site, override);
  applied.push(`pace: ${pace.perSecond}/s, burst ${pace.burst}`);
  noteOverride(
    site,
    "PACING_SET",
    "api-pacing",
    `API calls now run at about ${pace.perSecond} a second with a burst of ${pace.burst}.`,
  );
}

function noteOverride(
  site: string,
  code: string,
  restriction: "volume-cap" | "api-pacing",
  plainEnglish: string,
): void {
  noteRestriction(site, {
    code,
    restriction,
    reason: "the user lifted a restriction",
    overridable: true,
    howToOverride: `site_mapper({action:"restrictions",site:${JSON.stringify(site)},restrictions:{volumeCap:"reset",pace:"reset"}})`,
    plainEnglish,
  });
}

/** Applies an override now, in this process; returns the labels of what changed. */
export function applyRestrictionOverrides(
  site: string,
  overrides: RestrictionOverrides,
  account = "default",
): string[] {
  const name = siteName(site);
  const applied: string[] = [];
  if (overrides.unpauseApi && getBreakerState(name, account)) {
    clearBreaker(name, account);
    applied.push("api: unpaused");
    noteRestriction(name, {
      code: "API_UNPAUSED",
      restriction: "api-pause",
      reason: "the user lifted the 24-hour API pause",
      overridable: true,
      howToOverride: `site_mapper({action:"restrictions",site:${JSON.stringify(name)},restrictions:{unpauseApi:true}})`,
      plainEnglish: "Direct API calls are unpaused. A new bot check would pause them again.",
    });
  }
  if (overrides.volumeCap) applyVolumeCap(name, overrides.volumeCap, account, applied);
  if (overrides.pace) applyPace(name, overrides.pace, applied);
  if (overrides.clear429 && clearPacePenalty(name)) {
    applied.push("429 slowdown: cleared");
    noteRestriction(name, {
      code: "SLOWDOWN_CLEARED",
      restriction: "rate-limit-slowdown",
      reason: "the user ended the 10-minute 429 slowdown",
      overridable: true,
      howToOverride: `site_mapper({action:"restrictions",site:${JSON.stringify(name)},restrictions:{clear429:true}})`,
      plainEnglish: "The slowdown is over; API calls run at the site's normal pace again.",
    });
  }
  return applied;
}

function pathOf(site: string): string {
  return join(siteDir(siteName(site)), FILE);
}

/** The overrides saved beside a site's model, if any. A broken file means none. */
export async function readSavedRestrictions(site: string): Promise<SavedRestrictions | undefined> {
  try {
    const value = JSON.parse(await readFile(pathOf(site), "utf8")) as Partial<SavedRestrictions>;
    if (!isRecord(value)) return undefined;
    const saved: SavedRestrictions = { version: 1 };
    if (typeof value.unpauseRequestedAt === "string")
      saved.unpauseRequestedAt = value.unpauseRequestedAt;
    if (value.volumeCap === "off") saved.volumeCap = "off";
    else if (isRecord(value.volumeCap)) saved.volumeCap = volumeValues(value.volumeCap);
    if (isRecord(value.pace)) saved.pace = paceValues(value.pace);
    return saved;
  } catch {
    return undefined;
  }
}

function mergeSaved(
  current: SavedRestrictions | undefined,
  overrides: RestrictionOverrides,
  now: string,
): SavedRestrictions {
  const saved: SavedRestrictions = { ...(current ?? { version: 1 }), version: 1 };
  if (overrides.unpauseApi) saved.unpauseRequestedAt = now;
  if (overrides.volumeCap === "reset") delete saved.volumeCap;
  else if (overrides.volumeCap === "off") saved.volumeCap = "off";
  else if (isRecord(overrides.volumeCap))
    saved.volumeCap = {
      ...(isRecord(saved.volumeCap) ? saved.volumeCap : {}),
      ...overrides.volumeCap,
    };
  if (overrides.pace === "reset") delete saved.pace;
  else if (isRecord(overrides.pace)) saved.pace = { ...(saved.pace ?? {}), ...overrides.pace };
  return saved;
}

/** Saves an override beside the site's model so a daemon and a CLI share it. */
export async function saveRestrictionOverrides(
  site: string,
  overrides: RestrictionOverrides,
): Promise<SavedRestrictions> {
  const current = await readSavedRestrictions(site);
  const saved = mergeSaved(current, overrides, new Date().toISOString());
  await mkdir(siteDir(siteName(site)), { recursive: true });
  await writeAtomic(pathOf(site), JSON.stringify(saved, null, 2) + "\n");
  return saved;
}

/** Applies a site's saved overrides when a client starts (the API pause only to an older trip). */
export async function applySavedRestrictionOverrides(
  site: string,
  account = "default",
): Promise<void> {
  const saved = await readSavedRestrictions(site).catch(() => undefined);
  if (!saved) return;
  const requestedAt = Date.parse(saved.unpauseRequestedAt ?? "");
  const breaker = getBreakerState(site, account);
  if (breaker && Number.isFinite(requestedAt) && breaker.trippedAt <= requestedAt)
    clearBreaker(site, account);
  if (saved.volumeCap === "off") humanBudget.setBypass(site, true, account);
  else if (isRecord(saved.volumeCap)) humanBudget.setCaps(site, saved.volumeCap, account);
  if (saved.pace) setPace(site, saved.pace);
}

/** What is in force for a site now, plus the overrides saved beside its model. */
export async function restrictionStatus(
  site: string,
  account = "default",
): Promise<Record<string, unknown>> {
  const name = siteName(site);
  const breaker = getBreakerState(name, account);
  const budget = humanBudget.status(name, account);
  const pace = paceStatus(name);
  const saved = await readSavedRestrictions(name);
  return {
    site: name,
    api: breaker
      ? {
          paused: true,
          vendor: breaker.vendor,
          until: new Date(breaker.until).toISOString(),
          plainEnglish: `API calls are paused until ${new Date(breaker.until).toISOString()} after a ${breaker.vendor} bot check; the live page is used instead.`,
        }
      : { paused: false, plainEnglish: "API calls are not paused." },
    volumeCap: {
      ...budget.caps,
      bypassed: budget.bypassed,
      plainEnglish: budget.bypassed
        ? "The human volume cap is off."
        : `At most ${budget.caps.readsPerMinute} reads a minute, ${budget.caps.writesPerSecond} writes a second and ${budget.caps.lanes} lanes.`,
    },
    pacing: {
      perSecond: pace.perSecond,
      burst: pace.burst,
      slowedDown: pace.limited,
      ...(pace.limited ? { until: new Date(pace.penaltyUntil).toISOString() } : {}),
      plainEnglish: pace.limited
        ? `The site asked for fewer calls, so the pace is halved until ${new Date(pace.penaltyUntil).toISOString()}.`
        : `About ${pace.perSecond} calls a second with a burst of ${pace.burst}.`,
    },
    ...(saved ? { overrides: saved } : {}),
  };
}
