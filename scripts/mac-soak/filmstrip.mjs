import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { cdpCall, cdpTargets, delay, execAsync, waitFor } from "./cli-exec.mjs";

// The contact sheet that proves the soak happened: up to 16 labeled frames in a 4-column grid.
// ffmpeg draws it when available; otherwise headless Chrome renders the same grid, so
// screenshots/mac-soak-grid.png is produced on every macOS runner either way.

export const GRID_FILE = "mac-soak-grid.png";
export const HTML_FILE = "mac-soak-grid.html";
export const MAX_FRAMES = 16;
export const COLUMNS = 4;
export const CELL_WIDTH = 480;
export const IMAGE_HEIGHT = 300;
export const LABEL_HEIGHT = 30;

const FONT_CANDIDATES = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
  "/Library/Fonts/Arial.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
];

/** Pure layout for the contact sheet: which frames, how many rows, and the pixel size. */
export function planGrid(names, options = {}) {
  const columns = options.columns ?? COLUMNS;
  const maxFrames = options.maxFrames ?? MAX_FRAMES;
  const frames = names.slice(0, maxFrames);
  const rows = frames.length === 0 ? 0 : Math.ceil(frames.length / columns);
  return {
    columns,
    rows,
    frames,
    width: columns * CELL_WIDTH,
    height: rows * (IMAGE_HEIGHT + LABEL_HEIGHT),
    cellWidth: CELL_WIDTH,
    imageHeight: IMAGE_HEIGHT,
    labelHeight: LABEL_HEIGHT,
    frameCount: frames.length,
  };
}

/** Frames for the grid, balanced across the phases instead of one alphabetical pile. */
export async function collectFilmstripFrames(dir, options = {}) {
  const maxFrames = options.maxFrames ?? MAX_FRAMES;
  const names = (await readdir(dir).catch(() => []))
    .filter((name) => name.endsWith(".png") && name !== GRID_FILE)
    .sort();
  const primary = names.filter((name) => !name.endsWith("-cdp.png"));
  return orderFilmstripFrames(primary.length > 0 ? primary : names, maxFrames);
}

export function frameCategory(name) {
  if (name.startsWith("site-actions-")) return "real-actions";
  if (name.startsWith("site-")) return "real-sites";
  if (name.startsWith("cursor-box")) return "cursor-box";
  if (name.startsWith("side-panel")) return "side-panel";
  if (name.startsWith("handoff")) return "handoff";
  return "other";
}

const CATEGORY_ORDER = [
  "cursor-box",
  "real-sites",
  "real-actions",
  "side-panel",
  "handoff",
  "other",
];

/** Round-robin across categories so every phase reaches the contact sheet. */
export function orderFilmstripFrames(names, maxFrames = MAX_FRAMES) {
  const groups = new Map(CATEGORY_ORDER.map((category) => [category, []]));
  for (const name of names) groups.get(frameCategory(name)).push(name);
  for (const list of groups.values()) list.sort();
  const ordered = [];
  let progressed = true;
  while (ordered.length < maxFrames && progressed) {
    progressed = false;
    for (const category of CATEGORY_ORDER) {
      const list = groups.get(category);
      if (list.length === 0) continue;
      ordered.push(list.shift());
      progressed = true;
      if (ordered.length === maxFrames) break;
    }
  }
  return ordered;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The grid as one self-contained page (file:// images), used by the Chrome renderer. */
export function buildFilmstripHtml({ plan, dir, title = "Graft macOS soak" }) {
  const cells = plan.frames.map((name) => {
    const src = pathToFileURL(join(dir, name)).href;
    return `<figure><img src="${escapeHtml(src)}" alt=""><figcaption>${escapeHtml(name)}</figcaption></figure>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)} contact sheet</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #0c0c0e; color: #f2f2f7;
  font: 16px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
header { padding: 28px 24px 10px; }
h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }
p { margin: 6px 0 0; font-size: 14px; color: #98989f; }
main { display: grid; grid-template-columns: repeat(${plan.columns}, 1fr); gap: 12px; padding: 12px 24px 28px; }
figure { margin: 0; background: #141416; border: 1px solid #26262a; border-radius: 10px; overflow: hidden; }
img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: #000; }
figcaption { padding: 8px 10px; font: 13px ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #c7c7cc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style></head>
<body><header><h1>${escapeHtml(title)} contact sheet</h1>
<p>${plan.frameCount} frame${plan.frameCount === 1 ? "" : "s"} · ${plan.columns} columns · Retina PNGs</p></header>
<main>${cells.join("")}</main></body></html>
`;
}

async function findFont() {
  return FONT_CANDIDATES.find((path) => existsSync(path));
}

function labelFilter(name, fontFile) {
  const label = name.replace(/[\\:'%]/g, " ");
  const parts = [
    `drawtext=text='${label}'`,
    "fontcolor=white",
    "fontsize=17",
    "x=10",
    "y=h-23",
    "box=1",
    "boxcolor=0x000000AA",
    "boxborderw=6",
  ];
  if (fontFile) parts.push(`fontfile=${fontFile}`);
  return parts.join(":");
}

async function renderCell(frame, cellPath, fontFile) {
  const filter = [
    `scale=${CELL_WIDTH - 16}:${IMAGE_HEIGHT - 16}:force_original_aspect_ratio=decrease`,
    `pad=${CELL_WIDTH}:${IMAGE_HEIGHT}:(${CELL_WIDTH}-iw)/2:(${IMAGE_HEIGHT}-ih)/2:color=0x141416`,
    `pad=${CELL_WIDTH}:${IMAGE_HEIGHT + LABEL_HEIGHT}:0:0:color=0x0c0c0e`,
    labelFilter(basename(frame), fontFile),
  ].join(",");
  const res = await execAsync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-i", frame, "-vf", filter, "-frames:v", "1", cellPath],
    { timeoutMs: 10_000 },
  );
  return res.code === 0;
}

async function makeGridWithFfmpeg({ plan, dir, outPath }) {
  const probe = await execAsync("ffmpeg", ["-version"], { timeoutMs: 10_000 }).catch(() => ({
    code: 1,
  }));
  if (probe.code !== 0) return { ok: false, reason: "ffmpeg-missing" };
  const work = await mkdtemp(join(tmpdir(), "graft-filmstrip-"));
  try {
    const fontFile = await findFont();
    for (const [index, name] of plan.frames.entries()) {
      const cell = join(work, `cell-${String(index).padStart(2, "0")}.png`);
      const rendered = await renderCell(join(dir, name), cell, fontFile);
      if (!rendered) return { ok: false, reason: `ffmpeg-cell-failed:${name}` };
    }
    const res = await execAsync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-framerate",
        "1",
        "-start_number",
        "0",
        "-i",
        join(work, "cell-%02d.png"),
        "-vf",
        `tile=${plan.columns}x${plan.rows}:padding=10:margin=10:color=0x0c0c0e`,
        "-frames:v",
        "1",
        outPath,
      ],
      { timeoutMs: 60_000 },
    );
    const info = res.code === 0 ? await stat(outPath).catch(() => null) : null;
    return info && info.size > 0
      ? { ok: true, bytes: info.size }
      : { ok: false, reason: "ffmpeg-tile-failed" };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function openBlankTab(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: "PUT" });
  if (!res.ok) throw new Error(`CDP new tab failed with HTTP ${res.status}`);
  return res.json();
}

async function waitForImages(ws) {
  return waitFor(
    async () => {
      const reply = await cdpCall(ws, "Runtime.evaluate", {
        expression:
          '[...document.images].every((image) => image.complete) && document.fonts.status === "loaded"',
        returnByValue: true,
      }).catch(() => undefined);
      return reply?.result?.value === true;
    },
    20_000,
    400,
  );
}

async function captureGridTab(ctx, htmlPath, outPath, plan) {
  const tab = await openBlankTab(ctx.cdpPort);
  try {
    await cdpCall(tab.webSocketDebuggerUrl, "Page.enable");
    await cdpCall(tab.webSocketDebuggerUrl, "Emulation.setDeviceMetricsOverride", {
      width: plan.width,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdpCall(tab.webSocketDebuggerUrl, "Page.navigate", {
      url: pathToFileURL(htmlPath).href,
    });
    await waitForImages(tab.webSocketDebuggerUrl);
    await delay(400);
    const metrics = await cdpCall(tab.webSocketDebuggerUrl, "Page.getLayoutMetrics");
    const css = metrics?.cssContentSize ?? metrics?.contentSize ?? {};
    const height = Math.max(plan.height, Math.ceil(Number(css.height) || plan.height));
    const shot = await cdpCall(tab.webSocketDebuggerUrl, "Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: plan.width, height, scale: 1 },
    });
    if (!shot?.data) return { ok: false, reason: "empty-chrome-screenshot" };
    await writeFile(outPath, Buffer.from(shot.data, "base64"));
    const info = await stat(outPath).catch(() => null);
    return info && info.size > 0
      ? { ok: true, bytes: info.size, height }
      : { ok: false, reason: "chrome-screenshot-empty-file" };
  } finally {
    await fetch(`http://127.0.0.1:${ctx.cdpPort}/json/close/${tab.id}`).catch(() => undefined);
  }
}

async function makeGridWithChrome({ ctx, htmlPath, outPath, plan }) {
  if (!ctx.cdpPort) return { ok: false, reason: "no-cdp-port" };
  const targets = await cdpTargets(ctx.cdpPort).catch(() => []);
  if (!targets.length) return { ok: false, reason: "chrome-not-reachable" };
  return captureGridTab(ctx, htmlPath, outPath, plan).catch((error) => ({
    ok: false,
    reason: String(error?.message ?? error),
  }));
}

/**
 * Build screenshots/mac-soak-grid.png from the soak's own PNGs. Never throws: every renderer
 * failure becomes a recorded reason, and the HTML sheet stays beside the PNG for inspection.
 */
export async function buildFilmstrip({ outDir, cdpPort, dryRun = false, maxFrames = MAX_FRAMES }) {
  const dir = join(outDir, "screenshots");
  const outPath = join(dir, GRID_FILE);
  const htmlPath = join(dir, HTML_FILE);
  if (dryRun) return { ok: true, skipped: true, reason: "dry-run", grid: null, frames: [] };
  await mkdir(dir, { recursive: true });
  const names = await collectFilmstripFrames(dir, { maxFrames });
  if (names.length === 0) {
    return { ok: true, skipped: true, reason: "no-frames", grid: null, frames: [] };
  }
  const plan = planGrid(names, { maxFrames });
  await writeFile(htmlPath, buildFilmstripHtml({ plan, dir }), "utf8");
  const attempts = [];
  const ctx = { cdpPort };
  const ffmpeg = await makeGridWithFfmpeg({ plan, dir, outPath }).catch((error) => ({
    ok: false,
    reason: String(error?.message ?? error),
  }));
  attempts.push({ renderer: "ffmpeg", ...ffmpeg });
  if (!ffmpeg.ok) {
    const chrome = await makeGridWithChrome({ ctx, htmlPath, outPath, plan });
    attempts.push({ renderer: "chrome", ...chrome });
  }
  const rendered = attempts.some((attempt) => attempt.ok);
  return {
    ok: rendered,
    grid: rendered ? outPath : null,
    html: htmlPath,
    frames: names,
    plan: {
      columns: plan.columns,
      rows: plan.rows,
      width: plan.width,
      height: plan.height,
      frameCount: plan.frameCount,
    },
    attempts,
  };
}
