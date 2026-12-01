import { TranscriptModel } from "@graft/ui";
import {
  ORB_BOX_MODE,
  type OrbBoxMode,
  type OrbLayout,
  type OrbToContent,
} from "./orb-messages.js";
import { answerWide } from "./orb-answer.js";
import { sendHandoffAnswer } from "./orb-handoff-island.js";
import { islandState, type OrbViewModel } from "./orb-view.js";

// orb.html's half of the one box: whether the overlay folded it to the working bar, the hand-off
// it was handed, the live transcript the bar opens in place (fed by the same chat events the box
// already follows, rendered by the side panel's own transcript), and the size it reports.

export interface BoxDeps {
  tabId: number;
  model: OrbViewModel;
  render(): void;
  toContent(message: OrbToContent): void;
}

export class BoxMode {
  readonly transcript = new TranscriptModel();
  private handoffTab: number | undefined;

  constructor(private readonly deps: BoxDeps) {}

  /** Hears the overlay's mode for this tab, then asks for it once (it may have spoken first). */
  listen(): void {
    chrome.runtime.onMessage.addListener((message: Partial<OrbBoxMode>, sender) => {
      if (message?.kind !== ORB_BOX_MODE || sender.tab?.id !== this.deps.tabId) return;
      this.apply(message as OrbBoxMode);
    });
    this.deps.toContent({ kind: "graft.orb.mode-ask" });
  }

  apply(mode: OrbBoxMode): void {
    const { model } = this.deps;
    model.folded = mode.folded;
    // Folding away always comes back as the bar, never a half-open transcript.
    if (mode.folded) model.expanded = false;
    this.handoffTab = mode.handoff?.tabId;
    model.handoff = mode.handoff
      ? {
          message: mode.handoff.message ?? "Graft needs you in this tab.",
          ...(mode.handoff.confirm ? { confirm: mode.handoff.confirm } : {}),
        }
      : undefined;
    model.caption = mode.caption;
    this.deps.render();
  }

  /** The bar was clicked: the same box opens in place on the live transcript. */
  expand(): void {
    this.deps.model.expanded = true;
    this.deps.render();
    this.deps.toContent({ kind: "graft.orb.expand" });
  }

  collapse(): void {
    this.deps.model.expanded = false;
    this.deps.render();
  }

  handoffDone(answer: string): void {
    this.answer(answer ? { answer: answer.slice(0, 2000) } : "done");
  }

  handoffSkip(): void {
    this.answer("cancelled");
  }

  private answer(value: Parameters<typeof sendHandoffAnswer>[1]): void {
    if (this.handoffTab === undefined) return;
    sendHandoffAnswer(this.handoffTab, value);
    this.handoffTab = undefined;
    this.deps.model.handoff = undefined;
    this.deps.render();
  }
}

/** The layout the overlay sizes the frame for. */
export function boxLayout(model: OrbViewModel): OrbLayout {
  if (model.learning) return "teach";
  const state = islandState(model);
  if (state === "answer") return answerWide(model.line?.text ?? "") ? "wide" : "answer";
  return state;
}

/** The box's measured size: the bar hugs its words, so its frame is as wide as the bar itself. */
export function measureBox(root: HTMLElement, model: OrbViewModel): OrbToContent {
  const box = root.getBoundingClientRect();
  const island = root.querySelector<HTMLElement>(".island");
  const layout = boxLayout(model);
  const pad = box.width - contentWidth(root);
  const hugs = layout === "working" && island;
  const width = hugs ? island.getBoundingClientRect().width + pad : box.width;
  return {
    kind: "graft.orb.panel",
    width: Math.ceil(width),
    height: Math.ceil(box.height),
    layout,
  };
}

function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}
