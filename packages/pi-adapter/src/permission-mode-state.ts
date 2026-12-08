import { DEFAULT_PERMISSION_MODE, type PermissionMode } from "@graft/protocol";

// The permission mode the user chose in their browser. A UI connection carries it, so a run's
// instructions match what the engine enforces. Guard is the default before any page connects.
let current: PermissionMode = DEFAULT_PERMISSION_MODE;

export function setPermissionMode(mode: PermissionMode | undefined): void {
  current = mode ?? DEFAULT_PERMISSION_MODE;
}

export function currentPermissionMode(): PermissionMode {
  return current;
}
