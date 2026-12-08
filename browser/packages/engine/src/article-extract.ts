// Clean article extraction: the main text of a page as Markdown, with its title, author, date,
// site and lead image, and none of the menus, ads, share bars or comment widgets. It runs on a
// parsed document (the offscreen document's parser), so a page fetched with no tab reads the
// same as an open one. A site whose article lives in a known container is one line in SITES.

export interface Article {
  url: string;
  title: string;
  byline?: string;
  published?: string;
  siteName?: string;
  lang?: string;
  image?: string;
  excerpt?: string;
  markdown: string;
  words: number;
}

/** Hosts (or host suffixes) whose article body is in a known element. */
export const ARTICLE_SITES: Record<string, string> = {
  "substack.com": ".available-content, .body.markup",
  "medium.com": "article",
  "github.com": "article.markdown-body, .markdown-body",
  "wikipedia.org": "#mw-content-text .mw-parser-output",
  "dev.to": "#article-body",
  "news.ycombinator.com": ".fatitem, .comment-tree",
  "stackoverflow.com": "#question .s-prose, .answer .s-prose",
  "nytimes.com": "section[name=articleBody]",
  "theguardian.com": "#maincontent, [data-gu-name=body]",
  "bbc.com": "main article, #main-content article",
  "bbc.co.uk": "main article, #main-content article",
  "ghost.io": ".gh-content, .post-content",
};

const NOISE =
  "script, style, noscript, template, iframe, svg, canvas, form, button, input, select, textarea, nav, aside, footer, header, [role=navigation], [role=banner], [role=contentinfo], [role=complementary], [aria-hidden=true], [hidden], .ad, .ads, .advert, .advertisement, .share, .social, .newsletter, .subscribe, .related, .comments, #comments, .cookie, .popup, .modal, .sidebar";
const NEGATIVE =
  /comment|footer|sidebar|share|social|promo|related|newsletter|subscribe|advert|banner|cookie|nav|menu|breadcrumb/i;
const POSITIVE = /article|content|entry|post|story|body|main|text|prose/i;

function siteSelector(host: string, extra?: string): string | undefined {
  if (extra) return extra;
  for (const [site, selector] of Object.entries(ARTICLE_SITES))
    if (host === site || host.endsWith("." + site)) return selector;
  return undefined;
}

function meta(doc: Document, ...names: string[]): string | undefined {
  for (const name of names) {
    const element = doc.querySelector(
      `meta[property="${name}"], meta[name="${name}"], meta[itemprop="${name}"]`,
    );
    const value = element?.getAttribute("content")?.trim();
    if (value) return value;
  }
  return undefined;
}

/** Schema.org Article data, when the page has it. */
function jsonLd(doc: Document): Record<string, unknown> | undefined {
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(script.textContent ?? "") as unknown;
      const items = (Array.isArray(parsed) ? parsed : [parsed]).flatMap((item) =>
        item &&
        typeof item === "object" &&
        Array.isArray((item as { "@graph"?: unknown })["@graph"])
          ? ((item as { "@graph": unknown[] })["@graph"] as unknown[])
          : [item],
      );
      const article = items.find((item) =>
        /Article|Posting|Report|BlogPosting/.test(
          String((item as { "@type"?: unknown })?.["@type"] ?? ""),
        ),
      );
      if (article) return article as Record<string, unknown>;
    } catch {
      // Broken JSON-LD is common; the meta tags still answer.
    }
  }
  return undefined;
}

function authorOf(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(authorOf).filter(Boolean).join(", ") || undefined;
  if (typeof value === "object") return authorOf((value as { name?: unknown }).name);
  return undefined;
}

function score(element: Element): number {
  const text = element.textContent ?? "";
  const paragraphs = element.querySelectorAll("p").length;
  const links = [...element.querySelectorAll("a")].reduce(
    (sum, a) => sum + (a.textContent?.length ?? 0),
    0,
  );
  const density = text.length ? 1 - links / text.length : 0;
  const label = `${element.id} ${element.className}`;
  const bonus = (POSITIVE.test(label) ? 1.4 : 1) * (NEGATIVE.test(label) ? 0.3 : 1);
  const tag = element.tagName === "ARTICLE" || element.tagName === "MAIN" ? 1.5 : 1;
  return (text.length / 100 + paragraphs * 3) * density * bonus * tag;
}

/** The element holding the article: a known container, then <article>/<main>, then the best-scored block. */
function mainElement(doc: Document, host: string, selector?: string): Element {
  const known = siteSelector(host, selector);
  if (known) {
    const found = [...doc.querySelectorAll(known)];
    if (found.length === 1 && found[0]) return found[0];
    if (found.length > 1) {
      const wrap = doc.createElement("div");
      for (const item of found) wrap.append(item.cloneNode(true));
      return wrap;
    }
  }
  const candidates = [...doc.querySelectorAll("article, main, [role=main], section, div")];
  let best: Element = doc.body ?? doc.documentElement;
  let top = 0;
  for (const element of candidates) {
    const value = score(element);
    if (value > top) {
      top = value;
      best = element;
    }
  }
  return best;
}

function inline(node: Node, base: string): string {
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/g, " ");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const inner = [...element.childNodes].map((child) => inline(child, base)).join("");
  switch (element.tagName) {
    case "A": {
      const href = element.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return inner;
      try {
        return inner.trim() ? `[${inner.trim()}](${new URL(href, base).toString()})` : "";
      } catch {
        return inner;
      }
    }
    case "STRONG":
    case "B":
      return inner.trim() ? `**${inner.trim()}**` : "";
    case "EM":
    case "I":
      return inner.trim() ? `*${inner.trim()}*` : "";
    case "CODE":
      return element.closest("pre") ? inner : `\`${inner}\``;
    case "BR":
      return "\n";
    case "IMG": {
      const src = element.getAttribute("src") ?? element.getAttribute("data-src");
      if (!src || src.startsWith("data:")) return "";
      try {
        return `![${element.getAttribute("alt") ?? ""}](${new URL(src, base).toString()})`;
      } catch {
        return "";
      }
    }
    default:
      return inner;
  }
}

function blocks(element: Element, base: string, out: string[]): void {
  for (const child of element.children) {
    const tag = child.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const text = inline(child, base).trim();
      if (text) out.push(`${"#".repeat(Number(tag[1]))} ${text}`);
    } else if (tag === "P" || tag === "FIGCAPTION") {
      const text = inline(child, base).trim();
      if (text) out.push(text);
    } else if (tag === "PRE") {
      out.push("```\n" + (child.textContent ?? "").replace(/\n$/, "") + "\n```");
    } else if (tag === "BLOCKQUOTE") {
      const text = inline(child, base).trim();
      if (text)
        out.push(
          text
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n"),
        );
    } else if (tag === "UL" || tag === "OL") {
      const items = [...child.children].filter((item) => item.tagName === "LI");
      out.push(
        items
          .map(
            (item, index) => `${tag === "OL" ? `${index + 1}.` : "-"} ${inline(item, base).trim()}`,
          )
          .join("\n"),
      );
    } else if (tag === "TABLE") {
      const rows = [...child.querySelectorAll("tr")].map((row) =>
        [...row.children].map((cell) => inline(cell, base).trim().replace(/\|/g, "/")),
      );
      if (rows.length && rows[0]) {
        out.push(
          [rows[0], rows[0].map(() => "---"), ...rows.slice(1)]
            .map((row) => `| ${row.join(" | ")} |`)
            .join("\n"),
        );
      }
    } else if (tag === "IMG" || tag === "HR") {
      const text = tag === "HR" ? "---" : inline(child, base);
      if (text) out.push(text);
    } else if (child.children.length) {
      blocks(child, base, out);
    } else {
      const text = inline(child, base).trim();
      if (text) out.push(text);
    }
  }
}

/** The article in a parsed document. `selector` names the container when the guess is wrong. */
export function extractArticle(doc: Document, url: string, selector?: string): Article {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    // A page with no address still reads.
  }
  const ld = jsonLd(doc);
  const title =
    meta(doc, "og:title", "twitter:title") ??
    (typeof ld?.headline === "string" ? ld.headline : undefined) ??
    doc.querySelector("h1")?.textContent?.trim() ??
    doc.title.trim();
  const root = mainElement(doc, host, selector).cloneNode(true) as Element;
  for (const noise of root.querySelectorAll(NOISE)) noise.remove();
  const out: string[] = [];
  blocks(root, url, out);
  // The title repeated as the first heading is dropped.
  if (out[0] && out[0].replace(/^#+\s*/, "").trim() === title) out.shift();
  const markdown = out
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const byline = authorOf(ld?.author) ?? meta(doc, "author", "article:author", "parsely-author");
  const published =
    (typeof ld?.datePublished === "string" ? ld.datePublished : undefined) ??
    meta(doc, "article:published_time", "datePublished", "date") ??
    doc.querySelector("time[datetime]")?.getAttribute("datetime") ??
    undefined;
  const article: Article = {
    url,
    title,
    markdown,
    words: markdown.split(/\s+/).filter(Boolean).length,
  };
  const optional: Record<string, string | undefined> = {
    byline,
    published,
    siteName: meta(doc, "og:site_name", "application-name") ?? (host || undefined),
    lang: doc.documentElement.getAttribute("lang") ?? undefined,
    image: meta(doc, "og:image", "twitter:image"),
    excerpt: meta(doc, "og:description", "description", "twitter:description"),
  };
  for (const [key, value] of Object.entries(optional))
    if (value) (article as unknown as Record<string, unknown>)[key] = value;
  return article;
}

/** Known oEmbed endpoints; any other page is asked for its own <link type="application/json+oembed">. */
export const OEMBED_PROVIDERS: { match: RegExp; endpoint: string }[] = [
  {
    match: /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//,
    endpoint: "https://www.youtube.com/oembed",
  },
  { match: /^https?:\/\/(www\.)?vimeo\.com\//, endpoint: "https://vimeo.com/api/oembed.json" },
  {
    match: /^https?:\/\/(www\.)?(x|twitter)\.com\/[^/]+\/status\//,
    endpoint: "https://publish.twitter.com/oembed",
  },
  { match: /^https?:\/\/open\.spotify\.com\//, endpoint: "https://open.spotify.com/oembed" },
  { match: /^https?:\/\/(www\.)?soundcloud\.com\//, endpoint: "https://soundcloud.com/oembed" },
  { match: /^https?:\/\/(www\.)?reddit\.com\//, endpoint: "https://www.reddit.com/oembed" },
  { match: /^https?:\/\/(www\.)?tiktok\.com\//, endpoint: "https://www.tiktok.com/oembed" },
  {
    match: /^https?:\/\/(www\.)?flickr\.com\//,
    endpoint: "https://www.flickr.com/services/oembed/",
  },
  { match: /^https?:\/\/[^/]+\.substack\.com\//, endpoint: "https://substack.com/api/v1/oembed" },
  { match: /^https?:\/\/(www\.)?giphy\.com\//, endpoint: "https://giphy.com/services/oembed" },
];

/** The oEmbed request for a URL at a known provider, or undefined to discover it from the page. */
export function oembedRequest(
  url: string,
  options: { maxwidth?: number | undefined } = {},
): string | undefined {
  const provider = OEMBED_PROVIDERS.find((item) => item.match.test(url));
  if (!provider) return undefined;
  const request = new URL(provider.endpoint);
  request.searchParams.set("url", url);
  request.searchParams.set("format", "json");
  if (options.maxwidth) request.searchParams.set("maxwidth", String(options.maxwidth));
  return request.toString();
}

/** A page's own oEmbed link, read from its HTML head without a parser. */
export function oembedLink(html: string, base: string): string | undefined {
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/type=["']application\/json\+oembed["']/i.test(tag)) continue;
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href) continue;
    try {
      return new URL(href.replace(/&amp;/g, "&"), base).toString();
    } catch {
      return undefined;
    }
  }
  return undefined;
}
