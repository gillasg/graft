import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  cdpCall,
  cdpTargets,
  delay,
  parseTrailingJson,
  runGraft,
  runGraftCell,
  waitFor,
} from "./cli-exec.mjs";

// The side panel is the same product surface as the Cursor Box, so the soak audits it as a real
// page: its own tab, its own layout widths, and real clicks on the Worked-for row and the model
// picker. Every state gets a Retina PNG.

export const PANEL_SHOTS = ["sp-collapsed", "sp-expanded", "sp-controls", "sp-narrow", "sp-wide"];

export const PANEL_WIDTHS = { narrow: 380, wide: 760 };
export const PANEL_HEIGHT = 900;

export function panelViewport(kind) {
  return {
    width: kind === "wide" ? PANEL_WIDTHS.wide : PANEL_WIDTHS.narrow,
    height: PANEL_HEIGHT,
    deviceScaleFactor: 2,
    mobile: false,
  };
}

/** Pure read of what the panel is showing, used for the collapsed/expanded/controls checks. */
export function parsePanelStats(text) {
  const value = String(text ?? "");
  return {
    chars: value.length,
    workedFor: /worked for/i.test(value),
    thinking: /thinking/i.test(value),
    controls: /hydrogen|gemini|thinking level|medium/i.test(value),
    stopped: /stopped/i.test(value),
    running: /working|running/i.test(value),
  };
}

export function clickByTextExpression(pattern) {
  const source = typeof pattern === "string" ? pattern : pattern.source;
  return `(() => {
  const wanted = new RegExp(${JSON.stringify(source)}, "i");
  const nodes = [...document.querySelectorAll('button, [role="button"], summary, [aria-expanded]')];
  const hit = nodes.find((node) => wanted.test((node.textContent || "").trim()));
  if (!hit) return { clicked: false };
  hit.click();
  return { clicked: true, text: (hit.textContent || "").trim().slice(0, 80) };
})()`;
}

export function clickSelectorExpression(selector) {
  return `(() => {
  const hit = document.querySelector(${JSON.stringify(selector)});
  if (!hit) return { clicked: false };
  hit.click();
  return { clicked: true, text: (hit.textContent || "").trim().slice(0, 80) };
})()`;
}

async function extensionHost(ctx) {
  const targets = await cdpTargets(ctx.cdpPort).catch(() => []);
  const urls = targets.map((target) => String(target.url ?? ""));
  const tabs = parseTrailingJson(
    (await runGraft(["tabs", "--json"], { timeoutMs: 20_000 })).stdout,
  );
  for (const tab of Array.isArray(tabs) ? tabs : []) urls.push(String(tab.url ?? ""));
  const url =
    urls.find((candidate) => candidate.includes("/sidepanel.html")) ??
    urls.find((candidate) => candidate.includes("/orb.html")) ??
    urls.find((candidate) => candidate.startsWith("chrome-extension://"));
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

async function openPanelTab(host) {
  const panelUrl = `chrome-extension://${host}/sidepanel.html`;
  const code = [
    "let page;",
    "try {",
    `  page = await browser.openTab(${JSON.stringify(panelUrl)}, { newTab: true, foreground: true });`,
    "} catch {",
    `  page = await browser.keepPage(${JSON.stringify(panelUrl)}, { foreground: true });`,
    "}",
    "await page.waitForTimeout(900);",
    "return JSON.stringify({ tabId: page.id });",
  ].join("\n");
  const res = await runGraftCell(code, {
    session: "mac-soak-macos-ux",
    timeoutSec: 35,
    timeoutMs: 40_000,
  });
  return parseTrailingJson(res.stdout) ?? null;
}

async function closePanelTab(tabId) {
  if (!Number.isSafeInteger(tabId)) return false;
  const res = await runGraftCell(`await browser.closeTab(${tabId}); return "closed";`, {
    session: "mac-soak-macos-ux",
    timeoutSec: 20,
    timeoutMs: 25_000,
  });
  return res.code === 0;
}

async function panelTarget(cdpPort) {
  return waitFor(
    async () => {
      const targets = await cdpTargets(cdpPort).catch(() => []);
      return targets.find((target) => String(target.url ?? "").includes("sidepanel.html"));
    },
    20_000,
    500,
  );
}

async function panelText(ws) {
  const reply = await cdpCall(ws, "Runtime.evaluate", {
    // The panel's chat lives in its own iframe: parent innerText alone is only the header, so
    // "Worked for" and the model pickers were invisible to the audit.
    expression: `(() => {
      const own = document.body ? document.body.innerText : '';
      const frame = document.getElementById('chat-frame');
      let inner = '';
      try { inner = frame && frame.contentDocument && frame.contentDocument.body ? frame.contentDocument.body.innerText : ''; } catch { inner = ''; }
      return own + '\\n' + inner;
    })()`,
    returnByValue: true,
  }).catch(() => undefined);
  return String(reply?.result?.value ?? "");
}

async function waitPanelReady(ws, timeoutMs = 20_000) {
  return waitFor(
    async () => {
      const text = await panelText(ws);
      return text.trim().length > 20 ? text : undefined;
    },
    timeoutMs,
    500,
  );
}

async function clickInPanel(ws, expression) {
  const reply = await cdpCall(ws, "Runtime.evaluate", {
    expression,
    returnByValue: true,
  }).catch(() => undefined);
  await delay(700);
  return reply?.result?.value ?? { clicked: false };
}

async function capturePanel(ctx, ws, name) {
  const path = join(ctx.outDir, "screenshots", `${name}.png`);
  const shot = await cdpCall(ws, "Page.captureScreenshot", { format: "png" }).catch(
    () => undefined,
  );
  if (!shot?.data) return null;
  await writeFile(path, Buffer.from(shot.data, "base64"));
  const info = await stat(path).catch(() => null);
  return info && info.size > 0 ? { name, bytes: info.size } : null;
}

async function captureStates(ctx, ws) {
  const shots = [];
  const collapsedStats = parsePanelStats(await panelText(ws));
  shots.push(await capturePanel(ctx, ws, "sp-collapsed"));
  const expandClick = await clickInPanel(ws, clickByTextExpression("worked for|thinking|steps"));
  let expandedStats = parsePanelStats(await panelText(ws));
  let fallbackClick;
  if (expandedStats.chars <= collapsedStats.chars) {
    fallbackClick = await clickInPanel(ws, clickSelectorExpression('[aria-expanded="false"]'));
    expandedStats = parsePanelStats(await panelText(ws));
  }
  shots.push(await capturePanel(ctx, ws, "sp-expanded"));
  const pickerClick = await clickInPanel(
    ws,
    clickByTextExpression("hydrogen|gemini|thinking|medium"),
  );
  const controlsStats = parsePanelStats(await panelText(ws));
  shots.push(await capturePanel(ctx, ws, "sp-controls"));
  return {
    shots,
    collapsedStats,
    expandedStats,
    controlsStats,
    expandClick,
    fallbackClick,
    pickerClick,
  };
}

async function captureWidths(ctx, ws) {
  const shots = [];
  for (const kind of ["narrow", "wide"]) {
    await cdpCall(ws, "Emulation.setDeviceMetricsOverride", panelViewport(kind)).catch(
      () => undefined,
    );
    await delay(500);
    shots.push(await capturePanel(ctx, ws, `sp-${kind}`));
  }
  await cdpCall(ws, "Emulation.clearDeviceMetricsOverride").catch(() => undefined);
  return shots;
}

function panelShotNames(shotList) {
  return shotList.filter(Boolean).map((shot) => shot.name);
}

function panelVerdict(parts) {
  const checks = [
    parts.shots.length === PANEL_SHOTS.length,
    parts.collapsedContent,
    parts.expandedChanged,
    parts.controlsVisible,
  ];
  return checks.every(Boolean);
}

async function panelResult(ctx, host, opened, target) {
  const ws = target.webSocketDebuggerUrl;
  // Wait for the panel's own iframe to render: an early capture read eight characters and called
  // a working panel empty.
  await waitPanelReady(ws).catch(() => "");
  const states = await captureStates(ctx, ws);
  const widthShots = await captureWidths(ctx, ws);
  const shots = panelShotNames([...states.shots, ...widthShots]);
  const expandedChanged =
    states.expandedStats.chars > states.collapsedStats.chars ||
    states.expandedStats.thinking !== states.collapsedStats.thinking;
  const controlsVisible = states.controlsStats.controls || states.pickerClick?.clicked === true;
  const collapsedContent = states.collapsedStats.chars > 20;
  return {
    ok: panelVerdict({
      shots,
      collapsedContent,
      expandedChanged,
      controlsVisible,
    }),
    extensionHost: host,
    tabId: opened?.tabId ?? null,
    collapsedWorkedFor: states.collapsedStats.workedFor,
    collapsedContent,
    expandedChanged,
    controlsVisible,
    expandClick: states.expandClick,
    fallbackClick: states.fallbackClick,
    pickerClick: states.pickerClick,
    collapsedChars: states.collapsedStats.chars,
    expandedChars: states.expandedStats.chars,
    shots,
    widthShots: panelShotNames(widthShots),
  };
}

export async function runSidePanelAudit(ctx) {
  const host = await extensionHost(ctx);
  if (!host) return { ok: false, error: "extension host not found", shots: [] };
  const opened = await openPanelTab(host);
  const target = await panelTarget(ctx.cdpPort);
  if (!target?.webSocketDebuggerUrl) {
    await closePanelTab(opened?.tabId);
    return { ok: false, error: "side panel page never appeared", shots: [] };
  }
  try {
    return await panelResult(ctx, host, opened, target);
  } finally {
    await closePanelTab(opened?.tabId);
  }
}
