import type { ReadResult } from "./read-cmd.js";

// The daemon-free half of `graft read --static`: one plain HTTP fetch turned into Markdown
// with browser-crawl's static scrape (no tab, no JavaScript, no Chrome cookies). Used when
// --static was asked for but no Graft daemon is running to make the request through Chrome.
// Imported lazily by read-cmd so a normal daemon-backed read never pays for the crawler.

export interface StaticReadOptions {
  selector?: string;
  max: number;
  timeoutMs: number;
  now?: () => number;
}

export async function staticRead(url: string, options: StaticReadOptions): Promise<ReadResult> {
  const now = options.now ?? Date.now;
  const started = now();
  const { scrape } = await import("@browserkit/tools/browser-crawl");
  const page = await scrape(url, {
    render: "static",
    timeoutMs: options.timeoutMs,
    formats: ["markdown", "metadata"],
    ...(options.selector ? { includeTags: [options.selector] } : {}),
  });
  if (page.error) throw new Error(page.error);
  const markdown = page.markdown ?? page.mainMarkdown ?? "";
  const kept = markdown.slice(0, options.max);
  const host = ((): string => {
    try {
      return new URL(page.finalUrl || url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  return {
    mode: "static",
    url,
    finalUrl: page.finalUrl || url,
    title: page.title ?? "",
    siteName: host,
    markdown: kept,
    text: kept,
    words: markdown.split(/\s+/).filter(Boolean).length,
    chars: markdown.length,
    truncated: markdown.length > options.max,
    ms: now() - started,
    notes: [
      "read with no daemon running: standalone HTTP fetch, so no Chrome cookies and no JavaScript",
    ],
  };
}
