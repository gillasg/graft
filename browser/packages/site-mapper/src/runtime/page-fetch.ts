// Fetching a server-rendered page for a page endpoint: its embedded state, the fields its CSS
// extractor names, or the named slices when `select` is set. Slices are made in the page, so a
// huge blob never crosses the bridge.
import { extractEmbedded } from "../infer/html.js";
import type { PageEndpoint } from "../types.js";
import type { PageDataOptions } from "../page-data.js";
import { pageDataExpression, sliceEmbedded } from "../page-data.js";
import { pageExtractExpression } from "./page-extract.js";
import { paceOnChallenge } from "./client-helpers.js";
import type { RateLimiter } from "./limits.js";
import { takePace } from "../pace.js";
import type { PageTransport, Transport } from "./transports.js";

export interface PageFetchClient {
  site: string;
  page: Transport;
  direct: Transport;
  limiter: RateLimiter;
  options: { transport?: "auto" | "direct" | "page"; account?: string };
}

/** A page endpoint's URL with its path parameters filled. */
export function pageUrl(page: PageEndpoint, params: Record<string, string>): string {
  let path = page.path;
  for (const param of page.params) {
    const value = params[param.name];
    if (value === undefined) throw new Error(`${page.id} needs ${param.name}`);
    path = path.replace(`{${param.name}}`, encodeURIComponent(value));
  }
  return page.origin + path;
}

export async function fetchPageData(
  client: PageFetchClient,
  page: PageEndpoint,
  params: Record<string, string>,
  slice?: PageDataOptions,
): Promise<unknown> {
  await takePace(client.site);
  const url = pageUrl(page, params);
  const home = page.origin + "/";
  const pageTransport = client.page as Partial<PageTransport>;
  const inPage = pageTransport.inPage?.bind(pageTransport);
  if (inPage && (page.extractor || (client.options.transport ?? "auto") !== "direct"))
    return viaPage(client.limiter, page, url, home, inPage, slice);
  const request = {
    operationId: page.id,
    origin: page.origin,
    method: "GET",
    url,
    headers: { accept: "text/html" },
  };
  const response = await client.limiter.run(() => client.direct.send(request, { auth: [], home }));
  paceOnChallenge(client.site, response, client.options.account);
  return embeddedAnswer(String(response.text ?? ""), slice);
}

async function viaPage(
  limiter: RateLimiter,
  page: PageEndpoint,
  url: string,
  home: string,
  inPage: (home: string, expression: string) => Promise<unknown>,
  slice?: PageDataOptions,
): Promise<unknown> {
  if (page.extractor)
    return limiter.run(() => inPage(home, pageExtractExpression(url, page.extractor)));
  if (slice) return limiter.run(() => inPage(home, pageDataExpression(url, slice)));
  const result = await limiter.run(() => inPage(home, pageExtractExpression(url, undefined)));
  return embeddedAnswer(String((result as { html?: string } | null)?.html ?? ""), undefined);
}

function embeddedAnswer(html: string, slice?: PageDataOptions): unknown {
  const embedded = extractEmbedded(html);
  return slice ? sliceEmbedded(embedded, slice) : embedded;
}
