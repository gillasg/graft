import { z } from "zod";
import { BrowserTargetKeySchema as target } from "./browser-inventory.js";
const frame = { frameId: z.string().max(256).optional(), frameKey: z.string().max(256).optional() };
/** Which mouse button, and which modifiers are held, for a click. */
export const pointerGesture = {
  button: z.enum(["left", "middle", "right", "back", "forward"]).optional(),
  modifiers: z
    .array(z.enum(["alt", "control", "meta", "shift"]))
    .max(4)
    .optional(),
};
const method = z
  .string()
  .regex(/^[A-Za-z]+\.[A-Za-z]+$/)
  .max(120);
export const browserCapabilitySteps = [
  z
    .object({
      op: z.literal("event"),
      target,
      action: z.enum(["subscribe", "poll", "dispose"]),
      event: z.string().max(120).optional(),
      subscriptionId: z.string().uuid().optional(),
      timeoutMs: z.number().int().min(0).max(8000).default(0),
      ...frame,
    })
    .strict(),
  z
    .object({
      op: z.literal("frames"),
      target,
      action: z.enum(["list", "evaluate", "cdp", "snapshot", "click", "fill"]),
      selector: z.string().max(512).optional(),
      backendNodeId: z.number().int().positive().optional(),
      value: z.string().max(20000).optional(),
      expression: z.string().max(20000).optional(),
      method: method.optional(),
      params: z.record(z.string(), z.unknown()).default({}),
      ...frame,
    })
    .strict(),
  z
    .object({
      op: z.literal("upload"),
      target,
      files: z.array(z.string().min(1).max(4096)).max(20),
      selector: z.string().max(512).optional(),
      backendNodeId: z.number().int().positive().optional(),
      ...frame,
    })
    .strict(),
  z
    .object({
      op: z.literal("downloads"),
      target,
      action: z.enum(["start", "wait", "cancel", "resolve"]),
      url: z.string().url().max(8192).optional(),
      downloadId: z.number().int().nonnegative().optional(),
      filename: z.string().max(512).optional(),
      token: z.string().uuid().optional(),
      timeoutMs: z.number().int().min(0).max(8000).default(0),
    })
    .strict(),
  z
    .object({
      op: z.literal("pointer"),
      target,
      action: z.enum(["click", "doubleClick", "hover", "drag"]),
      x: z.number().finite().min(0).max(50000),
      y: z.number().finite().min(0).max(50000),
      toX: z.number().finite().min(0).max(50000).optional(),
      toY: z.number().finite().min(0).max(50000).optional(),
      /** A drag's waypoints, in order: the pointer presses at the first and releases at the last. */
      path: z
        .array(
          z
            .object({
              x: z.number().finite().min(0).max(50000),
              y: z.number().finite().min(0).max(50000),
            })
            .strict(),
        )
        .min(2)
        .max(64)
        .optional(),
      /** Points between consecutive waypoints (or from start to end when no path is given). */
      steps: z.number().int().min(1).max(200).optional(),
      // Playwright's click({timeout}) arrives here from a locator: the step's own deadline.
      timeoutMs: z.number().int().min(100).max(120000).optional(),
      ...pointerGesture,
    })
    .strict(),
  z
    .object({ op: z.literal("keys"), target, keys: z.string().min(1).max(20000), ...frame })
    .strict(),
  z.object({ op: z.literal("reconnect"), target }).strict(),
] as const;
