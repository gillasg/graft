#!/usr/bin/env node
// StoreScore: deterministic, code-first scoring of one fetched store page.
//
// The score is arithmetic over measured signals in the page HTML. Every sub-score
// carries its measured values and the ladder that turned them into a score, so the
// aggregate can be recomputed by hand. There is no model call and no opaque number.
//
// Read-only by construction: this script parses HTML it is given, or fetches one URL
// with a single GET (no cookies, no form submission, no POST). It refuses to fetch a
// checkout/payment URL at all, and flags a fetched page that is a checkout/payment
// step as `paymentBoundary.reached` instead of going any further.
//
// Usage:
//   node storescore.mjs --html page.html [--url https://store.example/search?q=x]
//   node storescore.mjs --html -          (HTML on stdin)
//   node storescore.mjs --url https://store.example/search?q=x [--timeout-ms 15000]
//
// Exit codes: 0 scored, 1 fetch/read error, 2 usage, 3 payment boundary (refused).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEMA = "storescore/1";
const MAX_HTML_CHARS = 5_000_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const WEIGHTS = {
  listing_structure: 25,
  price_visibility: 20,
  search_and_filters: 15,
  category_coverage: 10,
  trust_and_contact: 15,
  commerce_path: 10,
  load_behaviour: 5,
};

// --- text helpers ---------------------------------------------------------

function stripScriptsAndStyles(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ");
}

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function safeCodePoint(code) {
  return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
}

function visibleText(html) {
  return decodeEntities(stripScriptsAndStyles(html).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function attributeValues(html, tag, attribute) {
  const pattern = new RegExp(`<${tag}\\b[^>]*\\b${attribute}\\s*=\\s*["']([^"']*)["']`, "gi");
  return [...html.matchAll(pattern)].map((match) => match[1]);
}

function hrefs(html) {
  return attributeValues(html, "a", "href");
}

function pathOf(raw, base) {
  try {
    return new URL(raw, base || "https://example.invalid").pathname;
  } catch {
    return raw.split(/[?#]/)[0];
  }
}

function distinct(values) {
  return [...new Set(values)];
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

// --- measured signals -----------------------------------------------------

function productLinks(html, base) {
  const productPath = /(?:^|\/)(?:dp|gp\/product|product|products|item|items|p)(?:\/|[-_]|$)/i;
  const productQuery = /[?&](?:product|item)[-_]?id=/i;
  const links = distinct(
    hrefs(html)
      .filter((href) => productPath.test(pathOf(href, base)) || productQuery.test(href))
      .map((href) => pathOf(href, base).replace(/\/$/, "")),
  );
  const dataIds = distinct(
    [...html.matchAll(/\bdata-(?:product|item)-id\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]),
  );
  return { distinctProductLinks: links, dataProductIdCount: dataIds.length };
}

function priceCount(text) {
  const symbolFirst = /(?:₹|Rs\.?|INR|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?/gi;
  return [...text.matchAll(symbolFirst)].length;
}

function elementLabels(html, tags) {
  const labels = [];
  for (const tag of tags) {
    const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, "gi");
    for (const match of html.matchAll(pattern)) labels.push(visibleText(match[1]));
  }
  return labels;
}

function searchAndFilterSignals(html) {
  const inputTags = html.match(/<input\b[^>]*>/gi) ?? [];
  const searchInput = inputTags.some((tag) =>
    /(?:type\s*=\s*["']search["']|role\s*=\s*["']searchbox["']|\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*search)/i.test(
      tag,
    ),
  );
  const selects = html.match(/<select\b[^>]*>[\s\S]*?(?:<\/select\s*>|$)/gi) ?? [];
  const clickable = [
    ...elementLabels(stripScriptsAndStyles(html), ["button", "a"]),
    ...attributeValues(html, "input", "value"),
    ...attributeValues(html, "button", "aria-label"),
    ...attributeValues(html, "a", "aria-label"),
  ];
  const filterLabels = clickable.filter((label) => /\b(?:filter|refine|filters)\b/i.test(label));
  const sortInLabels = clickable.some((label) => /\bsort\b/i.test(label));
  const sortInSelects = selects.some((select) =>
    /\bsort\b|price\s*[:\-]\s*(?:low|high)|popularity|relevance/i.test(visibleText(select)),
  );
  return {
    searchInput,
    filterControlCount: selects.length + distinct(filterLabels).length,
    sortControl: sortInLabels || sortInSelects,
  };
}

function categoryLinkCount(html, base) {
  const categoryPath = /categor|collection|department|browse|shop-by|\/c\/|\/shop\//i;
  return distinct(
    hrefs(html)
      .filter((href) => categoryPath.test(pathOf(href, base)))
      .map((href) => pathOf(href, base).replace(/\/$/, "")),
  ).length;
}

function trustSignals(html, text) {
  const lower = text.toLowerCase();
  const allHrefs = hrefs(html).join(" ");
  return {
    email: /mailto:|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(`${allHrefs} ${text}`),
    phone: /href\s*=\s*["']tel:/i.test(html) || /(?:\+?\d[\d\s-]{7,}\d)/.test(text),
    returnsOrRefunds: /\breturns?\b|\brefund(s| policy)?\b|\bexchange policy\b/.test(lower),
    shippingInfo: /\bshipping\b|\bdelivery (?:policy|charges|info|information)\b/.test(lower),
    contactPage: /contact/i.test(allHrefs) || /\bcontact us\b/.test(lower),
    legalLinks: /terms|privacy/i.test(allHrefs),
  };
}

function commerceSignals(html, text, productCount) {
  const clickable = [
    ...elementLabels(stripScriptsAndStyles(html), ["button", "a"]),
    ...attributeValues(html, "input", "value"),
  ];
  const addToCart = clickable.some((label) => /\badd to cart\b|add-to-cart/i.test(label));
  const cartLink =
    /\bmy cart\b|\bcart\s*\(\d+\)/i.test(text) ||
    hrefs(html).some((href) => /cart/i.test(pathOf(href, "")));
  const buyNow = clickable.some((label) => /\bbuy now\b/i.test(label));
  return { addToCart, cartLink, buyNowPresent: buyNow, productCount };
}

function ladder(count) {
  if (count >= 8) return 1;
  if (count >= 4) return 0.7;
  if (count >= 1) return 0.4;
  return 0;
}

// --- payment boundary -----------------------------------------------------

/** Evidence that this page (or URL) is a checkout/payment step. Never submits anything. */
export function detectPaymentBoundary(html, url = "") {
  const evidence = [];
  const path = pathOf(url, "");
  if (/\/(?:checkout|payment|payments|pay|place-order|order-summary)(?:\/|$)/i.test(path)) {
    evidence.push(`url:${path}`);
  }
  if (html) {
    const cardField =
      /autocomplete\s*=\s*["']cc-|name\s*=\s*["'][^"']*(?:card[\s_-]?number|cvv|cvc|card[\s_-]?expiry)/i;
    if (cardField.test(html)) evidence.push("card-field");
    const formAction = attributeValues(html, "form", "action").some((action) =>
      /\b(?:checkout|payment|pay)\b/i.test(action),
    );
    if (formAction) evidence.push("checkout-form-action");
    const clean = stripScriptsAndStyles(html);
    const paymentLabels = [
      ...elementLabels(clean, ["button", "a"]),
      ...attributeValues(clean, "input", "value"),
    ].filter((label) =>
      /\b(?:place order|pay now|proceed to pay|make payment|complete purchase)\b/i.test(label),
    );
    for (const label of distinct(paymentLabels)) evidence.push(`payment-button:${label}`);
  }
  return { reached: evidence.length > 0, evidence };
}

// --- scoring --------------------------------------------------------------

function signal(id, score, measured, formula) {
  return { id, weight: WEIGHTS[id], score, measured, formula };
}

export function scoreHtml(html, { url = "", load = null, notes: extraNotes = [] } = {}) {
  const source = String(html);
  const text = visibleText(source);
  const { distinctProductLinks, dataProductIdCount } = productLinks(source, url);
  const productCount = Math.max(distinctProductLinks.length, dataProductIdCount);

  const listing = signal(
    "listing_structure",
    ladder(productCount),
    {
      distinctProductLinks: distinctProductLinks.length,
      dataProductIds: dataProductIdCount,
      productCount,
    },
    "count = max(distinct product links, distinct data-product/item ids); >=8: 1, >=4: 0.7, >=1: 0.4, 0: 0",
  );

  const prices = priceCount(text);
  const coverage = productCount > 0 ? Math.min(1, prices / productCount) : 0;
  const priceScore = coverage >= 0.8 ? 1 : coverage >= 0.5 ? 0.7 : coverage > 0 ? 0.4 : 0;
  const price = signal(
    "price_visibility",
    priceScore,
    { priceCount: prices, productCount, coverage: round3(coverage) },
    "coverage = min(1, priceCount / productCount); >=0.8: 1, >=0.5: 0.7, >0: 0.4, 0: 0",
  );

  const search = searchAndFilterSignals(source);
  const searchScore =
    (search.searchInput ? 0.5 : 0) +
    (search.filterControlCount >= 1 ? 0.3 : 0) +
    (search.sortControl ? 0.2 : 0);
  const searchSignal = signal(
    "search_and_filters",
    searchScore,
    search,
    "search input present: 0.5; >=1 filter control (select or filter/refine control): 0.3; sort control present: 0.2",
  );

  const categories = categoryLinkCount(source, url);
  const category = signal(
    "category_coverage",
    ladder(categories),
    { distinctCategoryLinks: categories },
    "distinct category/collection/department links; >=8: 1, >=4: 0.7, >=1: 0.4, 0: 0",
  );

  const trust = trustSignals(source, text);
  const trustChecks = Object.values(trust).filter(Boolean).length;
  const trustSignal = signal(
    "trust_and_contact",
    trustChecks / Object.keys(trust).length,
    { checksPresent: trustChecks, checksTotal: Object.keys(trust).length, ...trust },
    "score = checks present / 6 (email, phone, returns/refunds, shipping info, contact page, legal links)",
  );

  const commerce = commerceSignals(source, text, productCount);
  const commerceScore =
    (commerce.addToCart ? 0.5 : 0) + (commerce.cartLink ? 0.3 : 0) + (productCount > 0 ? 0.2 : 0);
  const commerceSignal = signal(
    "commerce_path",
    commerceScore,
    commerce,
    "add-to-cart control present: 0.5; cart link present: 0.3; product links present: 0.2 (buyNowPresent is reported, not scored)",
  );

  const signals = [listing, price, searchSignal, category, trustSignal, commerceSignal];
  const notes = [...extraNotes];
  if (load) {
    const ok = load.status >= 200 && load.status < 300;
    const loadScore = !ok
      ? 0
      : load.elapsedMs <= 3000
        ? 1
        : load.elapsedMs <= 6000
          ? 0.7
          : load.elapsedMs <= 10000
            ? 0.4
            : 0.2;
    signals.push(
      signal(
        "load_behaviour",
        loadScore,
        { elapsedMs: Math.round(load.elapsedMs), status: load.status, bytes: load.bytes },
        "non-2xx: 0; <=3000ms: 1, <=6000ms: 0.7, <=10000ms: 0.4, else 0.2 (single GET of the scored URL)",
      ),
    );
  } else {
    notes.push("load_behaviour not measured from supplied HTML; excluded and weights renormalised");
  }
  if (/\b(?:captcha|are you a robot|verify you are human|unusual traffic)\b/i.test(text)) {
    notes.push(
      "page text suggests a bot check/captcha; signals describe the served page, not the real store",
    );
  }

  const measured = signals.filter((entry) => entry.id !== "load_behaviour" || load);
  const weightUsed = measured.reduce((sum, entry) => sum + entry.weight, 0);
  const weighted = measured.reduce((sum, entry) => sum + entry.weight * entry.score, 0);
  const score = weightUsed > 0 ? Math.round((1000 * weighted) / weightUsed) / 10 : null;
  const boundary = detectPaymentBoundary(source, url);

  return {
    schema: SCHEMA,
    url,
    aggregate: {
      score,
      max: 100,
      formula:
        "weighted mean of measured signal scores, renormalised over measured weights: sum(weight*score)/sum(weight)*100",
      weightsUsed: Object.fromEntries(measured.map((entry) => [entry.id, entry.weight])),
      excludedSignals: Object.keys(WEIGHTS).filter(
        (id) => !measured.some((entry) => entry.id === id),
      ),
    },
    signals,
    paymentBoundary: {
      reached: boundary.reached,
      stoppedBeforePay: boundary.reached,
      evidence: boundary.evidence,
      action: boundary.reached
        ? "stopped before pay: this is a checkout/payment step; nothing was submitted and no further step was taken"
        : "no checkout/payment step detected on this page",
    },
    notes,
  };
}

// --- CLI ------------------------------------------------------------------

function parseArgs(argv) {
  const args = { html: null, url: "", timeoutMs: DEFAULT_TIMEOUT_MS };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--html") args.html = argv[++i] ?? "";
    else if (flag === "--url") args.url = argv[++i] ?? "";
    else if (flag === "--timeout-ms") args.timeoutMs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!args.html && !args.url) throw new Error("one of --html or --url is required");
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) {
    throw new Error("--timeout-ms must be a positive number");
  }
  return args;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.stderr.write(
      "Usage: storescore.mjs --html <file|-> [--url <page-url>] | --url <page-url> [--timeout-ms <ms>]\n",
    );
    return 2;
  }

  // Stop before pay, before any fetch: a checkout/payment URL is never requested.
  if (args.url && !args.html && detectPaymentBoundary("", args.url).reached) {
    const boundary = detectPaymentBoundary("", args.url);
    process.stdout.write(
      `${JSON.stringify(
        {
          schema: SCHEMA,
          error: "payment-boundary",
          message:
            "Refusing to fetch a checkout/payment URL. Score the store, search or category page before this step instead.",
          paymentBoundary: {
            reached: true,
            stoppedBeforePay: true,
            evidence: boundary.evidence,
          },
        },
        null,
        2,
      )}\n`,
    );
    return 3;
  }

  let html;
  let load = null;
  const notes = [];
  try {
    if (args.html) {
      html = args.html === "-" ? await readStdin() : await readFile(args.html, "utf8");
    } else {
      const started = performance.now();
      const response = await fetch(args.url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(args.timeoutMs),
        headers: { "user-agent": USER_AGENT, accept: "text/html" },
      });
      const body = await response.text();
      const elapsedMs = performance.now() - started;
      if (args.url.startsWith("http")) {
        load = { elapsedMs, status: response.status, bytes: Buffer.byteLength(body) };
      }
      if (body.length > MAX_HTML_CHARS) {
        notes.push(`fetched HTML truncated to ${MAX_HTML_CHARS} chars for scoring`);
        html = body.slice(0, MAX_HTML_CHARS);
      } else {
        html = body;
      }
      if (response.url && response.url !== args.url) args.url = response.url;
    }
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({ schema: SCHEMA, error: "fetch-or-read-failed", message: String(error) }, null, 2)}\n`,
    );
    return 1;
  }

  process.stdout.write(
    `${JSON.stringify(scoreHtml(html, { url: args.url, load, notes }), null, 2)}\n`,
  );
  return 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
