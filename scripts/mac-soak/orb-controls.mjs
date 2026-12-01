import { cdpCall, cdpTargets } from "./cli-exec.mjs";

// A real click on the Cursor Box's own controls. The overlay is an extension page, so its
// buttons are plain DOM buttons once we find its DevTools target.

export function controlClickExpression(pattern) {
  const source = typeof pattern === "string" ? pattern : pattern.source;
  return `(() => {
  const wanted = new RegExp(${JSON.stringify(source)}, "i");
  const nodes = [...document.querySelectorAll('button, [role="button"], [aria-label]')];
  const label = (node) => ((node.textContent || '') + ' ' + (node.getAttribute('aria-label') || '')).trim();
  const hit = nodes.find((node) => wanted.test(label(node)));
  if (!hit) return { clicked: false, labels: nodes.slice(0, 12).map((node) => label(node).slice(0, 24)) };
  hit.click();
  return { clicked: true, text: label(hit).slice(0, 60) };
})()`;
}

async function orbFrame(cdpPort) {
  const targets = await cdpTargets(cdpPort).catch(() => []);
  return targets.find((target) => String(target.url ?? "").includes("/orb.html"));
}

/** Clicks a control whose text or aria-label matches, inside the Cursor Box overlay. */
export async function clickOrbControl(cdpPort, pattern) {
  const frame = await orbFrame(cdpPort);
  if (!frame?.webSocketDebuggerUrl) return { clicked: false, reason: "orb frame not found" };
  const reply = await cdpCall(frame.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression: controlClickExpression(pattern),
    returnByValue: true,
  }).catch(() => undefined);
  return reply?.result?.value ?? { clicked: false, reason: "no reply from orb frame" };
}
