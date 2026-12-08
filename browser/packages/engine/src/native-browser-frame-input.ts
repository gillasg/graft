// Acting inside one frame, and triggering a `javascript:` submit link the way the page would.
// Kept apart from the root-session input code because both are self-contained gestures.
import { send } from "./cdp/send.js";
import { disabledError, obscuredAtPointError } from "./observe/actionability-errors.js";
import { framePoint } from "./native-browser-input-page.js";
import { onNode } from "./native-browser-dom.js";
import { fillNode } from "./native-browser-input.js";
import { resolveFrameObject } from "./native-browser-frames.js";
import { clickAt } from "./native-browser-debugger.js";

export async function interactFrame(
  debuggee: chrome.debugger.Debuggee,
  frameId: string,
  selector: string | number,
  value?: string,
): Promise<unknown> {
  const objectId = await resolveFrameObject(debuggee, frameId, selector);
  try {
    const node = (await send(
      debuggee,
      "DOM.describeNode",
      { objectId },
      {
        label: "interactFrame",
      },
    )) as { node: { backendNodeId: number } };
    if (value !== undefined) {
      await fillNode(debuggee, node.node.backendNodeId, value);
      return { filled: true };
    }
    const point = await onNode<{
      x: number;
      y: number;
      activated?: boolean;
      disabled?: boolean;
      file?: boolean;
      blockedBy?: string;
      reason?: "moving" | "covered";
    }>(debuggee, node.node.backendNodeId, framePoint);
    if (point.file) throw new Error("FILE_INPUT");
    if (point.disabled) throw disabledError();
    if (point.reason === "covered")
      throw obscuredAtPointError(point.blockedBy ?? "another element");
    if (point.activated) return { clicked: true, activated: "dom" };
    // Input is sent to this frame's renderer session; same-process frames need the owner offset.
    const offset = await frameOffset(debuggee, frameId);
    await clickAt(debuggee, point.x + offset.x, point.y + offset.y);
    return { clicked: true };
  } finally {
    await send(debuggee, "Runtime.releaseObject", { objectId }, { label: "interactFrame" }).catch(
      () => undefined,
    );
  }
}
async function frameOffset(
  debuggee: chrome.debugger.Debuggee,
  frameId: string,
): Promise<{ x: number; y: number }> {
  const tree = (await send(debuggee, "Page.getFrameTree", undefined, { label: "frameOffset" })) as {
    frameTree: { frame: { id: string } };
  };
  if (tree.frameTree.frame.id === frameId) return { x: 0, y: 0 };
  const owner = (await send(
    debuggee,
    "DOM.getFrameOwner",
    { frameId },
    {
      label: "frameOffset",
    },
  )) as { backendNodeId: number };
  const box = (await send(
    debuggee,
    "DOM.getBoxModel",
    { backendNodeId: owner.backendNodeId },
    { label: "frameOffset" },
  )) as { model: { content: number[] } };
  return { x: box.model.content[0] ?? 0, y: box.model.content[1] ?? 0 };
}
