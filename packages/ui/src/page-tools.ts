// Page tools in the composer's + menu: each runs on the current tab through the extension (the
// page bridge turns the event into a worker message) and lands in this composer as context.

export type PageTool = "react-pick" | "translate" | "capture-area";

export const PAGE_TOOLS: { id: PageTool; icon: string; label: string; detail: string }[] = [
  {
    id: "react-pick",
    icon: "⚛",
    label: "Pick a React component",
    detail: "Hover the page and click a component: its name, source file and props come here.",
  },
  {
    id: "capture-area",
    icon: "⬚",
    label: "Capture an area",
    detail: "Drag a rectangle on the page: the screenshot is attached here.",
  },
  {
    id: "translate",
    icon: "文",
    label: "Translate page or selection",
    detail: "Translates the selected text, or the whole page when nothing is selected.",
  },
];

export function runPageTool(tool: PageTool): Promise<unknown> {
  return new Promise((resolve, reject) =>
    window.dispatchEvent(new CustomEvent("graft.page-tool", { detail: { tool, resolve, reject } })),
  );
}
