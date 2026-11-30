// Small pieces of the cursor overlay: its icon buttons, what counts as a click on the page, and
// the pill's measured width.

export function iconButton(text: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "ic";
  button.type = "button";
  button.textContent = text;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

export const AWAY_EVENTS = ["pointerdown", "mousedown", "touchstart"] as const;
/** A focus change this soon after a click on the page is the user's own. */
export const FOCUS_TOUCH_MS = 600;

/** The pill's full width, even while a width transition or a held layout is still settling, so
 * it is clamped inside the viewport by the width its words need, not a half-grown one. */
export function pillExtent(pill: HTMLElement): number {
  return Math.max(pill.offsetWidth, pill.scrollWidth);
}

/** Runs in the click itself, so the side panel opens with the user's gesture. */
export function send(kind: string): void {
  if (chrome.runtime?.id) void chrome.runtime.sendMessage({ kind }).catch(() => undefined);
}
