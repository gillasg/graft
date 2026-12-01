// The everyday sites a person actually uses, not toy domains. The macOS soak drives Graft
// against these production DOMs; a site that wall-blocks the runner's datacenter IP is reported
// as blocked (with its own screenshot) and the gauntlet moves straight to the next site.

export const REAL_SITES = [
  { slug: "amazon", url: "https://www.amazon.com", category: "commerce", heavy: true },
  { slug: "youtube", url: "https://www.youtube.com", category: "media", heavy: true },
  { slug: "github-trending", url: "https://github.com/trending", category: "dev", heavy: true },
  { slug: "hacker-news", url: "https://news.ycombinator.com", category: "news" },
  {
    slug: "wikipedia-apollo-11",
    url: "https://en.wikipedia.org/wiki/Apollo_11",
    category: "reference",
  },
  {
    slug: "reddit-programming",
    url: "https://www.reddit.com/r/programming",
    category: "community",
  },
  {
    slug: "stackoverflow-questions",
    url: "https://stackoverflow.com/questions",
    category: "dev",
  },
  { slug: "imdb-top-250", url: "https://www.imdb.com/chart/top/", category: "media" },
  { slug: "ebay", url: "https://www.ebay.com", category: "commerce" },
  { slug: "bbc-news", url: "https://www.bbc.com/news", category: "news" },
  { slug: "openlibrary", url: "https://openlibrary.org", category: "reference" },
  { slug: "pypi-requests", url: "https://pypi.org/project/requests/", category: "dev" },
  { slug: "npm-react", url: "https://www.npmjs.com/package/react", category: "dev" },
];

const BLOCK_STATUSES = new Map([
  [403, "http-403"],
  [429, "http-429"],
  [503, "http-503"],
]);

const BLOCK_TITLES = [
  { reason: "robot-check", pattern: /robot check|are you a robot/i },
  { reason: "cloudflare-challenge", pattern: /just a moment|attention required|cloudflare/i },
  { reason: "access-denied", pattern: /access denied|request blocked|403 forbidden/i },
];

const BLOCK_TEXT = [
  { reason: "amazon-robot-check", needle: "enter the characters you see below" },
  { reason: "amazon-robot-check", needle: "type the characters you see in this image" },
  { reason: "captcha", needle: "verify you are human" },
  { reason: "captcha", needle: "please verify you are a human" },
  { reason: "captcha", needle: "complete the captcha" },
  { reason: "cloudflare-challenge", needle: "checking your browser" },
  { reason: "cloudflare-challenge", needle: "enable javascript and cookies to continue" },
  { reason: "cloudflare-challenge", needle: "ddos protection by cloudflare" },
  { reason: "google-block", needle: "unusual traffic from your computer network" },
  { reason: "robot-check", needle: "we just need to make sure you're not a robot" },
  { reason: "robot-check", needle: "request unsuccessful. incapsula" },
  { reason: "access-denied", needle: "access denied" },
];

function normalized(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when a page is a datacenter CAPTCHA, Cloudflare challenge or hard robot block. */
export function detectSiteBlock({ url = "", title = "", text = "", status = 0 } = {}) {
  const code = Number(status) || 0;
  const address = normalized(url);
  const statusReason = BLOCK_STATUSES.get(code);
  if (statusReason) {
    return { blocked: true, reason: statusReason, evidence: `HTTP ${code}`, url: address };
  }
  const heading = normalized(title);
  for (const rule of BLOCK_TITLES) {
    if (rule.pattern.test(heading)) {
      return {
        blocked: true,
        reason: rule.reason,
        evidence: `title: ${heading.slice(0, 120)}`,
        url: address,
      };
    }
  }
  const body = normalized(text).toLowerCase();
  for (const rule of BLOCK_TEXT) {
    if (body.includes(rule.needle)) {
      return { blocked: true, reason: rule.reason, evidence: rule.needle, url: address };
    }
  }
  return { blocked: false, reason: null, evidence: "", url: address };
}

/** The roster entry for a URL, matching either the full URL or its host. */
export function findRealSite(url) {
  const address = String(url ?? "");
  return REAL_SITES.find(
    (site) => site.url === address || siteHost(site.url) === siteHost(address),
  );
}

/** `www.`-free host, used for site-to-API names and probe needles. */
export function siteHost(url) {
  try {
    return new URL(String(url)).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return String(url ?? "")
      .toLowerCase()
      .replace(/^www\./, "");
  }
}
