// Finding an element again when its backend id went away but the page did not change identity:
// a framework re-rendered the control, a virtual list recycled the row, a panel moved. Before a
// ref is declared stale, walk the live DOM (open shadow roots too) for the node that carries the
// ref's recorded role and name at the same position, and act on that. The walk is bounded so a
// huge page cannot turn a failed tap into a long stall.
import { evalIsolated } from "./cdp/isolated-world.js";
import { send } from "./cdp/send.js";
import { parseRefSignature } from "./observe/ref-signatures.js";
import type { AxRef } from "./native-browser-common.js";

/** The most elements one recovery walk may look at. */
export const DEREF_WALKER_BUDGET = 5000;

export interface RecoveredNode {
  backendNodeId: number;
  role: string;
  name: string;
}

/**
 * The live node with this ref's signature (role, name, nth), or undefined when it is gone.
 * Reads the element through an isolated world so page code cannot intercept the walk.
 */
export async function recoverRefNode(
  debuggee: chrome.debugger.Debuggee,
  ref: AxRef,
  budget = DEREF_WALKER_BUDGET,
): Promise<RecoveredNode | undefined> {
  const signature = ref.signature;
  const parsed = signature ? parseRefSignature(signature) : undefined;
  const role = (parsed?.role || ref.role || "").toLowerCase();
  const name = parsed?.name ?? ref.name ?? "";
  if (!role && !name) return undefined;
  const objectId = await resolveByRoleName(debuggee, role, name, parsed?.nth ?? 0, budget);
  if (!objectId) return undefined;
  try {
    const described = (await send(
      debuggee,
      "DOM.describeNode",
      { objectId },
      { label: "recoverRefNode" },
    )) as { node?: { backendNodeId?: number } };
    const backendNodeId = described.node?.backendNodeId;
    if (backendNodeId === undefined) return undefined;
    return { backendNodeId, role: ref.role, name: ref.name };
  } finally {
    await send(debuggee, "Runtime.releaseObject", { objectId }, { label: "recoverRefNode" }).catch(
      () => undefined,
    );
  }
}

async function resolveByRoleName(
  debuggee: chrome.debugger.Debuggee,
  role: string,
  name: string,
  nth: number,
  budget: number,
): Promise<string | undefined> {
  const evaluated = (await evalIsolated(
    debuggee,
    {
      expression: `(${findByRoleName.toString()})(${JSON.stringify({ role, name, nth, budget })})`,
      objectGroup: "graft-deref",
    },
    { label: "recoverRefNode", ms: 5_000 },
  ).catch(() => undefined)) as
    { result?: { objectId?: string }; exceptionDetails?: unknown } | undefined;
  if (evaluated?.exceptionDetails) return undefined;
  return evaluated?.result?.objectId;
}

/**
 * Page-side (isolated world): the element whose role, accessible-ish name and position match, or
 * null. Walks the light DOM of every root, open shadow roots included, and stops at the budget.
 */
function findByRoleName(input: {
  role: string;
  name: string;
  nth: number;
  budget: number;
}): Element | null {
  const norm = (value: string | null | undefined) =>
    String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.toLowerCase();
    const tag = el.tagName;
    if (tag === "A") return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "CANVAS") return "canvas";
    if (tag !== "INPUT") return "";
    const type = (el as HTMLInputElement).type;
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    return "textbox";
  };
  const nameOf = (el: Element): string => {
    const labelled = (el.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
    return norm(
      el.getAttribute("aria-label") || labelled || (el as HTMLElement).innerText || el.textContent,
    );
  };
  const wantedRole = norm(input.role).toLowerCase();
  const wantedName = norm(input.name);
  const roots: (Document | ShadowRoot)[] = [document];
  const matches: Element[] = [];
  let seen = 0;
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index];
    if (!root) continue;
    for (const el of root.querySelectorAll("*")) {
      if (++seen > input.budget) return matches[input.nth] ?? matches[0] ?? null;
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (wantedRole && roleOf(el) !== wantedRole) continue;
      if (wantedName && nameOf(el) !== wantedName) continue;
      if (!wantedRole && !wantedName) continue;
      matches.push(el);
      if (matches.length > input.nth) return matches[input.nth] ?? null;
    }
  }
  return matches[input.nth] ?? matches[0] ?? null;
}
