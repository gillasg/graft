import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { loadCapture, mergeCaptures, parseCapture } from "./load/index.js";
import { buildSiteModel, type Stage } from "./pipeline.js";
import {
  addLearnedNoise,
  learnedNoise,
  listFlows,
  readOverrides,
  saveFlow,
  saveModel,
  siteName,
  type FlowMeta,
  type SaveResult,
} from "./registry.js";
import type { Recording } from "./record.js";
import type { Exchange, SiteModel } from "./types.js";
import type { StorageSnapshot } from "./infer/trace.js";

// The everyday workflows on top of the registry: add captures to a site, rebuild its API from
// every flow recorded so far (merging, never overwriting), and save the result as a version.

export interface RebuildOptions {
  until?: Stage;
  workDir?: string;
  title?: string;
}

export interface RebuildResult extends Partial<SaveResult> {
  model: SiteModel;
  stage: Stage;
  learned: string[];
}

function mergeStorage(storages: (FlowMeta["storage"] | undefined)[]): StorageSnapshot | undefined {
  const merged: StorageSnapshot = {};
  for (const storage of storages) {
    if (storage?.localStorage)
      merged.localStorage = { ...merged.localStorage, ...storage.localStorage };
    if (storage?.sessionStorage)
      merged.sessionStorage = { ...merged.sessionStorage, ...storage.sessionStorage };
  }
  return merged.localStorage || merged.sessionStorage ? merged : undefined;
}

/**
 * The most flow capture bytes and flows read for one site at once. A site folder that grew huge
 * (a local test server recorded for hours) must never parse gigabytes of HAR into the heap and
 * stall the event loop; the newest flows that fit are read and the rest are skipped.
 */
export const FLOW_LIMITS = {
  maxFileBytes: 48 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxFlows: 200,
};

export interface FlowLimits {
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFlows?: number;
}

export async function loadFlows(
  site: string,
  limits: FlowLimits = {},
): Promise<{ exchanges: Exchange[]; storage?: StorageSnapshot; skipped?: string[] }> {
  const { maxFileBytes, maxTotalBytes, maxFlows } = { ...FLOW_LIMITS, ...limits };
  const flows = (await listFlows(site)).sort((a, b) =>
    (b.meta.recordedAt ?? "").localeCompare(a.meta.recordedAt ?? ""),
  );
  const captures: Exchange[][] = [];
  const kept: typeof flows = [];
  const skipped: string[] = [];
  let total = 0;
  // One file at a time, newest first: peak memory stays one capture, and the loop yields between.
  for (const flow of flows) {
    const size = await stat(flow.harPath).then(
      (info) => info.size,
      () => -1,
    );
    if (size < 0) continue;
    if (kept.length >= maxFlows || size > maxFileBytes || total + size > maxTotalBytes) {
      skipped.push(flow.meta.name);
      continue;
    }
    total += size;
    captures.push(await loadCapture(flow.harPath, flow.meta.name));
    kept.push(flow);
  }
  const storage = mergeStorage(kept.map((flow) => flow.meta.storage));
  return {
    exchanges: mergeCaptures(captures),
    ...(storage ? { storage } : {}),
    ...(skipped.length ? { skipped } : {}),
  };
}

const inFlight = new Map<string, Promise<RebuildResult>>();

/**
 * Rebuilds a site's API from all its flows and saves it (unless stopped at an early stage).
 * Full rebuilds of one site that overlap share one run instead of stacking heavy work.
 */
export function rebuild(site: string, options: RebuildOptions = {}): Promise<RebuildResult> {
  const plain = !options.until && !options.workDir && !options.title;
  const key = siteName(site);
  const running = plain ? inFlight.get(key) : undefined;
  if (running) return running;
  const run = rebuildOnce(site, options);
  if (!plain) return run;
  inFlight.set(key, run);
  const clear = () => {
    if (inFlight.get(key) === run) inFlight.delete(key);
  };
  run.then(clear, clear);
  return run;
}

async function rebuildOnce(site: string, options: RebuildOptions): Promise<RebuildResult> {
  const name = siteName(site);
  const { exchanges, storage } = await loadFlows(name);
  if (!exchanges.length)
    throw new Error(`${name} has no recorded flows. Record one: browserkit map https://${name}`);
  const overrides = await readOverrides(name);
  const result = await buildSiteModel(exchanges, {
    site: name,
    overrides,
    learnedNoise: await learnedNoise(),
    ...(storage ? { storage } : {}),
    ...(options.until ? { until: options.until } : {}),
    ...(options.workDir ? { workDir: options.workDir } : {}),
    ...(options.title ? { title: options.title } : {}),
  });
  const learned = result.learned.map((item) => item.pattern);
  await addLearnedNoise(learned);
  if (result.stage !== "trace") return { model: result.model, stage: result.stage, learned };
  const saved = await saveModel(result.model, overrides);
  return { ...saved, model: result.model, stage: result.stage, learned };
}

/** Adds HAR or mitmproxy files to a site as flows. */
export async function importCaptures(site: string, paths: string[]): Promise<string[]> {
  const saved: string[] = [];
  for (const path of paths) {
    const data = await readFile(path);
    parseCapture(data, basename(path));
    const extension = extname(path).slice(1) || "har";
    saved.push(
      await saveFlow(
        siteName(site),
        { name: `import-${basename(path, extname(path))}`, recordedAt: new Date().toISOString() },
        data,
        extension,
      ),
    );
  }
  return saved;
}

/** Saves a finished browser recording as a flow. */
export function saveRecording(
  site: string,
  recording: Recording,
  meta: { name?: string; description?: string; steps?: string[] } = {},
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return saveFlow(
    siteName(site),
    {
      name: meta.name ?? `flow-${stamp}`,
      recordedAt: new Date().toISOString(),
      startUrl: recording.startUrl,
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.steps?.length ? { steps: meta.steps } : {}),
      ...(recording.storage ? { storage: recording.storage } : {}),
    },
    recording.har,
  );
}
