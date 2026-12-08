import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { cutAtBoundary } from "./site-tool-output.js";

// Any tool's text past 40 KB would crowd the model's context on every later turn. The whole text
// is written to the chat's workspace (`tool-output/`), and the model gets a 4 KB preview (never cut
// inside a JSON string) plus the file's path to read the rest. When a call fails, each screenshot
// it returned gets a caption naming the failure, and is saved next to it, so the model and the
// user see which step the picture belongs to.

export const SPILL_OVER_BYTES = 40 * 1024;
export const SPILL_PREVIEW_BYTES = 4 * 1024;

type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const safeName = (text: string): string =>
  text
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "tool";

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** The preview the model sees in place of an oversized text. */
export function spillPreview(text: string, path: string): string {
  const cut = cutAtBoundary(text, SPILL_PREVIEW_BYTES) || text.slice(0, SPILL_PREVIEW_BYTES);
  return `${cut}\n…\n[${Buffer.byteLength(text)} bytes in all; the whole output is in ${path}. Read it with workspace tools or browser_code instead of calling again.]`;
}

/** The first line of a failed call's text, for a screenshot caption. */
export function failureLine(content: readonly Block[]): string {
  for (const block of content) {
    if (block.type !== "text") continue;
    const line = block.text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => /error|fail|timeout|not[_ ]found|blocked|denied/i.test(part));
    if (line) return line.slice(0, 200);
  }
  return "the call failed";
}

/** Spills oversized text and captions error screenshots. Undefined when nothing changes. */
export async function spillToolResult(
  workspace: string,
  toolName: string,
  content: readonly Block[],
  isError: boolean,
): Promise<Block[] | undefined> {
  let changed = false;
  const output: Block[] = [];
  const name = safeName(toolName);
  const caption = isError ? failureLine(content) : "";
  let shot = 0;
  for (const block of content) {
    if (block.type === "text" && Buffer.byteLength(block.text) > SPILL_OVER_BYTES) {
      const relative = `tool-output/${name}-${stamp()}.txt`;
      try {
        await mkdir(join(workspace, "tool-output"), { recursive: true });
        await writeFile(join(workspace, relative), block.text);
        output.push({ type: "text", text: spillPreview(block.text, relative) });
      } catch {
        // No room to spill: still keep the model's context small.
        output.push({
          type: "text",
          text: `${cutAtBoundary(block.text, SPILL_PREVIEW_BYTES)}\n…\n[${Buffer.byteLength(block.text)} bytes; cut]`,
        });
      }
      changed = true;
      continue;
    }
    if (block.type === "image" && isError) {
      shot += 1;
      const extension = block.mimeType.includes("jpeg") ? "jpg" : "png";
      const relative = `tool-output/errors/${name}-${stamp()}-${shot}.${extension}`;
      let saved = "";
      try {
        await mkdir(join(workspace, "tool-output", "errors"), { recursive: true });
        await writeFile(join(workspace, relative), Buffer.from(block.data, "base64"));
        saved = ` (saved as ${relative})`;
      } catch {
        // The caption still names the failure.
      }
      output.push({
        type: "text",
        text: `Screenshot ${shot} when ${name} failed: ${caption}${saved}`,
      });
      output.push(block);
      changed = true;
      continue;
    }
    output.push(block);
  }
  return changed ? output : undefined;
}

export function toolOutputSpill(workspace: string | undefined): InlineExtension {
  return {
    name: "tool-output-spill",
    factory: (pi) => {
      pi.on("tool_result", async (event) => {
        if (!workspace) return undefined;
        const content = await spillToolResult(
          workspace,
          event.toolName,
          event.content as Block[],
          event.isError,
        );
        if (!content) return undefined;
        // The machine-readable copy is as large as the text: drop it with the text.
        return { content };
      });
    },
  };
}
