import type { HandoffIslandRequest } from "@browserkit/engine/cursor-bus";

// The hand-off, drawn by the cursor's own island. While the overlay is mounted the engine hands it
// the ask (cursor-bus.ts) instead of putting a second card on the page: the Working pill morphs in
// place into the request, the answer field, I'm done and Skip, then morphs straight back. It lives
// inside the overlay's closed shadow root, so the page can neither read the typed answer nor answer
// for the user, and it carries no attribute of its own.

export type HandoffAnswer = "done" | "cancelled" | { answer: string };

interface Size {
  w: number;
  h: number;
}

/** The island's hand-off view: built once, filled per request, emptied when it ends. */
export class HandoffIsland {
  readonly view: HTMLDivElement;
  private readonly text: HTMLParagraphElement;
  private readonly field: HTMLInputElement;
  private readonly done: HTMLButtonElement;
  private current: HandoffIslandRequest | undefined;

  constructor(
    doc: Document,
    private readonly onChange: () => void,
    private readonly reply: (tabId: number, answer: HandoffAnswer) => void = sendAnswer,
  ) {
    this.view = doc.createElement("div");
    this.view.className = "ask";
    this.view.setAttribute("role", "status");
    this.view.setAttribute("aria-label", "Graft needs you");
    this.text = doc.createElement("p");
    this.field = doc.createElement("input");
    this.field.type = "text";
    this.field.placeholder = "Or type the answer here…";
    this.field.setAttribute("aria-label", "Type the answer");
    this.field.addEventListener("keydown", this.onKey);
    for (const kind of ["keyup", "keypress", "input"])
      this.field.addEventListener(kind, (event) => event.stopPropagation());
    const row = doc.createElement("div");
    row.className = "row";
    this.done = askButton(doc, "done", "I'm done", () => this.finish());
    row.append(
      this.done,
      askButton(doc, "cancel", "Skip", () => this.answer("cancelled")),
    );
    this.view.append(this.text, this.field, row);
  }

  get active(): boolean {
    return this.current !== undefined;
  }

  get request(): HandoffIslandRequest | undefined {
    return this.current;
  }

  /** A bus event from the engine: a new ask, or `{ clear: true }` when the hand-off ended. */
  handle(detail: unknown): void {
    const request = detail as (HandoffIslandRequest & { clear?: boolean }) | null;
    if (!request || request.clear === true) this.clear();
    else if (Number.isSafeInteger(request.tabId)) this.show(request);
  }

  show(request: HandoffIslandRequest): void {
    this.current = request;
    this.text.textContent = String(request.message || "Graft needs you in this tab.").slice(0, 300);
    this.done.textContent = request.confirm ?? "I'm done";
    this.done.setAttribute("aria-label", this.done.textContent);
    this.field.value = "";
    this.onChange();
  }

  clear(): void {
    if (!this.current) return;
    this.current = undefined;
    this.field.value = "";
    this.onChange();
  }

  private finish(): void {
    const text = this.field.value.trim().slice(0, 2000);
    this.answer(text ? { answer: text } : "done");
  }

  private answer(value: HandoffAnswer): void {
    const request = this.current;
    if (!request) return;
    this.reply(request.tabId, value);
    this.clear();
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Enter") this.finish();
    else if (event.key === "Escape") this.answer("cancelled");
  };
}

function askButton(doc: Document, kind: string, label: string, run: () => void): HTMLButtonElement {
  const node = doc.createElement("button");
  node.type = "button";
  node.className = kind;
  node.textContent = label;
  node.setAttribute("aria-label", label);
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    run();
  });
  return node;
}

/** The same runtime answer the engine's standalone card sends (native-browser-handoff.ts). */
function sendAnswer(tabId: number, answer: HandoffAnswer): void {
  if (!chrome.runtime?.id) return;
  void chrome.runtime
    .sendMessage({ kind: "graft.handoff.answer", tabId, answer })
    .catch(() => undefined);
}

/**
 * Where the asking island sits: 12px below the target's ring (above it, or beside it, when there
 * is no room), never over it; without a target, where the Working pill already was, so it grows in
 * place. Always whole inside the viewport with a 16px margin.
 */
export function islandPlace(input: {
  box?: { x: number; y: number; width: number; height: number };
  from: { x: number; y: number };
  size: Size;
  viewport: Size;
}): { x: number; y: number } {
  const { box, from, size, viewport } = input;
  const margin = 16;
  const gap = 12;
  let x = from.x + size.w > viewport.w - margin ? viewport.w - size.w - margin : from.x;
  let y = from.y + size.h > viewport.h - margin ? viewport.h - size.h - margin : from.y;
  if (box) {
    x = box.x;
    if (box.y + box.height + gap + size.h <= viewport.h - margin) y = box.y + box.height + gap;
    else if (box.y - gap - size.h >= margin) y = box.y - gap - size.h;
    else {
      y = box.y;
      const right = box.x + box.width + gap;
      x = right + size.w <= viewport.w - margin ? right : box.x - gap - size.w;
    }
  }
  return {
    x: Math.max(margin, Math.min(viewport.w - size.w - margin, x)),
    y: Math.max(margin, Math.min(viewport.h - size.h - margin, y)),
  };
}

/**
 * One island, morphing: its size before and after a change is measured, then eased from one to
 * the other (width, height and corner radius in CSS), so the pill grows into the hand-off and
 * shrinks back instead of swapping surfaces. Reduced motion applies the change at once.
 */
export function morphIsland(
  pill: HTMLElement,
  reducedMotion: boolean,
  change: () => void,
  later: (run: () => void, ms: number) => void,
): void {
  const from = pill.hidden ? undefined : pill.getBoundingClientRect();
  pill.style.width = pill.style.height = "";
  change();
  if (reducedMotion || !from || pill.hidden) return;
  const to = { w: pill.offsetWidth, h: pill.offsetHeight };
  pill.style.width = from.width + "px";
  pill.style.height = from.height + "px";
  void pill.offsetWidth; // commit the start size so the transition runs from it
  pill.style.width = to.w + "px";
  pill.style.height = to.h + "px";
  later(() => {
    pill.style.width = pill.style.height = "";
  }, 340);
}

/** The pill fades and scales in where the box folded away, never popping in at full size. */
export function enterIsland(pill: HTMLElement): void {
  pill.classList.add("enter");
  requestAnimationFrame(() => pill.classList.remove("enter"));
}
