// How much a run may do without asking: read-only (look, never touch), guard (the default:
// ask before something consequential), or full access (act on the request as given).

export type PermissionMode = "read-only" | "guard" | "full-access";

/** The extension setting the engine and every Graft page read. */
export const PERMISSION_MODE_KEY = "graftPermissionMode";
export const DEFAULT_PERMISSION_MODE: PermissionMode = "guard";

export const PERMISSION_MODES: readonly PermissionMode[] = ["read-only", "guard", "full-access"];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "read-only" || value === "guard" || value === "full-access";
}

export function permissionModeLabel(mode: PermissionMode): string {
  if (mode === "read-only") return "Read-only";
  if (mode === "full-access") return "Full access";
  return "Guard";
}

export function permissionModeDetail(mode: PermissionMode): string {
  if (mode === "read-only")
    return "Reads pages and answers; it cannot click, type, submit or change anything.";
  if (mode === "full-access")
    return "Does what you ask without stopping to confirm, including submits you named.";
  return "Asks before anything consequential it was not asked for.";
}

/**
 * The instruction a run follows. Appended to the agent's system prompt when set; the default
 * mode adds nothing, because the prompt already says to ask before the unexpected.
 */
export function permissionDirective(mode: PermissionMode): string {
  if (mode === "read-only")
    return "Permissions are read-only: read and answer only. Do not click, type, submit, upload, send or change anything; if the task needs it, say so and stop.";
  if (mode === "full-access")
    return "Permissions are full access: carry out what the user asked, including submits they named, without asking to confirm. Still stop for payments, messages to people they did not name, and facts you had to guess.";
  return "";
}
