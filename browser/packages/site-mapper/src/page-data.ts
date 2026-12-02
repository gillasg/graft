// Page endpoints and page data: fetch the HTML from inside the site (with its cookies), then slice
// the embedded JSON in the page by path, array limit and byte budget. Only the selected values
// cross the bridge; the megabytes the page holds do not.
import type { JsonSelect } from "./select-json.js";
import { selectJson, selectJsonSource } from "./select-json.js";

export interface PageDataOptions {
  /** The element that holds the data, e.g. "script#__NEXT_DATA__". */
  selector?: string;
  /** A global the page's own code set, e.g. "__INITIAL_STATE__" (dots walk into it). */
  global?: string;
  select: JsonSelect;
  /** The most JSON text to return (default 200,000 characters). */
  maxBytes?: number;
  /** Percent-decode the element's text before parsing it. */
  decode?: "uri";
}

export interface PageDataResult {
  status: number;
  /** Bytes of HTML the page read, before slicing (when the browser saw it). */
  bytesRead?: number;
  /** Bytes of the sliced answer. */
  bytes: number;
  values: Record<string, unknown[]>;
  truncated: boolean;
  missing: string[];
}

// Runs in the page: fetch its own HTML, find the data, and slice it there. `selectJson` is
// embedded by source, so the page needs nothing from the caller.
const PAGE_DATA = `async (args) => {
${selectJsonSource()}
  const response = await fetch(args.url, { credentials: 'include', headers: { accept: 'text/html' } });
  const html = await response.text();
  const bytesRead = new TextEncoder().encode(html).length;
  try {
    let input;
    if (args.global) {
      input = window;
      for (const key of args.global.split('.')) input = input === null || input === undefined ? undefined : input[key];
      if (input === undefined) return { status: response.status, bytesRead, error: 'NOT_FOUND: the page has no global ' + args.global };
    } else {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const node = args.selector
        ? doc.querySelector(args.selector)
        : doc.querySelector('script#__NEXT_DATA__, script[type="application/ld+json"], script[type="application/json"]');
      if (!node) return { status: response.status, bytesRead, error: 'NOT_FOUND: no element holds the embedded data' };
      input = node.textContent || '';
    }
    if (typeof input === 'string' && args.decode === 'uri') input = decodeURIComponent(input);
    const result = selectJson(input, args.select, { maxBytes: args.maxBytes });
    return { status: response.status, bytesRead, ...result };
  } catch (error) {
    return { status: response.status, bytesRead, error: String(error && error.message || error) };
  }
}`;

export function pageDataExpression(url: string, options: PageDataOptions): string {
  const args = {
    url,
    selector: options.selector ?? null,
    global: options.global ?? null,
    select: options.select,
    maxBytes: options.maxBytes,
    decode: options.decode,
  };
  return `(${PAGE_DATA})(${JSON.stringify(args)})`;
}

/** Slices embedded data already read on the Node side (direct transport, no browser). */
export function sliceEmbedded(embedded: unknown, options: PageDataOptions): PageDataResult {
  return {
    status: 200,
    ...selectJson(embedded, options.select, { maxBytes: options.maxBytes, decode: options.decode }),
  };
}
