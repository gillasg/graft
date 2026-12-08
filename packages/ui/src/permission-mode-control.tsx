import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_KEY,
  PERMISSION_MODES,
  isPermissionMode,
  permissionModeDetail,
  permissionModeLabel,
  type PermissionMode,
} from "@graft/protocol";

// The user's choice of how much Graft may do without asking. It lives in the extension's own
// storage, so the engine and every Graft page read the same value; a chat's header shows it, and
// Settings → Agent permissions holds the same control for people who go looking.

export const PERMISSION_CHANGED_EVENT = "graft.permission-mode.changed";

export function readPermissionMode(): PermissionMode {
  try {
    const stored = localStorage.getItem(PERMISSION_MODE_KEY);
    return isPermissionMode(stored) ? stored : DEFAULT_PERMISSION_MODE;
  } catch {
    return DEFAULT_PERMISSION_MODE;
  }
}

export function writePermissionMode(mode: PermissionMode): void {
  try {
    localStorage.setItem(PERMISSION_MODE_KEY, mode);
  } catch {
    /* A private window may refuse storage; the session still follows the choice. */
  }
  const storage = (
    globalThis as {
      chrome?: { storage?: { local?: { set?(items: Record<string, unknown>): Promise<void> } } };
    }
  ).chrome?.storage?.local;
  void Promise.resolve(storage?.set?.({ [PERMISSION_MODE_KEY]: mode })).catch(() => undefined);
  window.dispatchEvent(new CustomEvent(PERMISSION_CHANGED_EVENT, { detail: mode }));
}

/** Keeps a control in step with the choice made in another Graft surface. */
export function usePermissionMode(): [PermissionMode, (mode: PermissionMode) => void] {
  const [mode, setMode] = useState<PermissionMode>(readPermissionMode);
  useEffect(() => {
    const sync = (): void => setMode(readPermissionMode());
    const changed = (event: Event): void => {
      const value = (event as CustomEvent).detail;
      if (isPermissionMode(value)) setMode(value);
    };
    window.addEventListener(PERMISSION_CHANGED_EVENT, changed);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PERMISSION_CHANGED_EVENT, changed);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [mode, writePermissionMode];
}

/** A compact chip in the chat header; its menu sets the mode. */
export function PermissionModeChip(): ReactElement {
  const [mode, setMode] = usePermissionMode();
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const toggle = (button: HTMLButtonElement): void => {
    const bounds = button.getBoundingClientRect();
    if (!menu.current) return;
    menu.current.style.left = `${Math.max(8, bounds.right - 240)}px`;
    menu.current.style.top = `${bounds.bottom + 6}px`;
    menu.current.togglePopover();
  };
  return (
    <>
      <button
        type="button"
        className="permission-chip"
        data-mode={mode}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={permissionModeDetail(mode)}
        onClick={(event) => toggle(event.currentTarget)}
      >
        {permissionModeLabel(mode)}
      </button>
      <div
        ref={menu}
        popover="auto"
        className="permission-menu"
        role="dialog"
        aria-label="Agent permissions"
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
      >
        {PERMISSION_MODES.map((item) => (
          <button
            key={item}
            type="button"
            data-current={String(item === mode)}
            onClick={() => {
              setMode(item);
              menu.current?.hidePopover();
            }}
          >
            <span className="permission-menu-label">{permissionModeLabel(item)}</span>
            <span className="permission-menu-detail">{permissionModeDetail(item)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Settings → Agent permissions: the same three choices, with room for the words. */
export function PermissionModeSettings(): ReactElement {
  const [mode, setMode] = usePermissionMode();
  return (
    <div className="permission-settings" role="radiogroup" aria-label="Agent permissions">
      {PERMISSION_MODES.map((item) => (
        <button
          key={item}
          type="button"
          role="radio"
          aria-checked={item === mode}
          data-current={String(item === mode)}
          onClick={() => setMode(item)}
        >
          <span className="permission-menu-label">{permissionModeLabel(item)}</span>
          <span className="permission-menu-detail">{permissionModeDetail(item)}</span>
        </button>
      ))}
    </div>
  );
}
