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
  {
    slug: "mdn-fetch-api",
    url: "https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API",
    category: "dev",
  },
  { slug: "arxiv-cs-ai", url: "https://arxiv.org/list/cs.AI/recent", category: "research" },
  { slug: "flipkart", url: "https://www.flipkart.com", category: "commerce", heavy: true },
  { slug: "apple-mac", url: "https://www.apple.com/mac/", category: "commerce", heavy: true },
  { slug: "stripe-docs-api", url: "https://docs.stripe.com/api", category: "dev" },
  { slug: "cloudflare-docs", url: "https://developers.cloudflare.com/", category: "dev" },
  {
    slug: "hacker-news-comments",
    url: "https://news.ycombinator.com/item?id=1",
    category: "news",
  },
  {
    slug: "google-scholar",
    url: "https://scholar.google.com/scholar?q=attention+is+all+you+need",
    category: "research",
  },
  {
    slug: "linkedin-jobs",
    url: "https://www.linkedin.com/jobs/search?keywords=software+engineer",
    category: "jobs",
  },
];

const BLOCK_STATUSES = new Map([
  [403, "http-403"],
  [429, "http-429"],
  [503, "http-503"],
]);

const BLOCK_TITLES = [
  { reason: "robot-check", pattern: /robot check|are you a robot/i },
  { reason: "cloudflare-challenge", pattern: /just a moment|attention required/i },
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
];

const LOGIN_WALL_URLS = [
  /\/authwall(?:\/|$|\?)/i,
  /\/uas\/login/i,
  /\/login(?:\/|$|\?)/i,
  /\/signin(?:\/|$|\?)/i,
  /\/sign-in(?:\/|$)/i,
  /\/checkpoint(?:\/|$|\?)/i,
];

const LOGIN_WALL_TITLES = [/^sign in\b/i, /^log in\b/i, /log in or sign up/i, /authwall/i];

const LOGIN_WALL_TEXT = [
  "join linkedin to see",
  "authwall",
  "sign in to continue to",
  "log in to continue to",
  "you must sign in to continue",
  "please sign in to continue",
];

function normalized(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function statusBlock(code, url) {
  const reason = BLOCK_STATUSES.get(code);
  return reason ? { blocked: true, reason, evidence: `HTTP ${code}`, url } : undefined;
}

function titleBlock(title, url) {
  for (const rule of BLOCK_TITLES) {
    if (rule.pattern.test(title)) {
      return {
        blocked: true,
        reason: rule.reason,
        evidence: `title: ${title.slice(0, 120)}`,
        url,
      };
    }
  }
  return undefined;
}

function textBlock(text, url) {
  for (const rule of BLOCK_TEXT) {
    if (text.includes(rule.needle)) {
      return { blocked: true, reason: rule.reason, evidence: rule.needle, url };
    }
  }
  return undefined;
}

/**
 * A login wall is a real wall, not a product failure: the public URL redirected to an auth page
 * or the page is the sign-in screen itself. Normal pages that merely mention "sign in" stay clean.
 */
function loginWallBlock(url, title, text) {
  const address = url.toLowerCase();
  if (LOGIN_WALL_URLS.some((pattern) => pattern.test(address))) {
    return { blocked: true, reason: "login-wall", evidence: `auth URL: ${url.slice(0, 120)}`, url };
  }
  for (const pattern of LOGIN_WALL_TITLES) {
    if (pattern.test(title)) {
      return {
        blocked: true,
        reason: "login-wall",
        evidence: `title: ${title.slice(0, 120)}`,
        url,
      };
    }
  }
  for (const needle of LOGIN_WALL_TEXT) {
    if (text.includes(needle)) {
      return { blocked: true, reason: "login-wall", evidence: needle, url };
    }
  }
  return undefined;
}

/** True when a page is a datacenter CAPTCHA, Cloudflare challenge, login wall or hard robot block. */
export function detectSiteBlock({ url = "", title = "", text = "", status = 0 } = {}) {
  const address = normalized(url);
  const heading = normalized(title);
  const body = normalized(text).toLowerCase();
  const hit =
    statusBlock(Number(status) || 0, address) ??
    titleBlock(heading, address) ??
    textBlock(body, address) ??
    loginWallBlock(address, heading, body);
  return hit ?? { blocked: false, reason: null, evidence: "", url: address };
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

/** The roster slice a suite runs: standard keeps the original 13, comprehensive runs all 22. */
export function selectRoster(limit) {
  const count = Number(limit);
  if (!Number.isFinite(count) || count <= 0) return REAL_SITES;
  return REAL_SITES.slice(0, Math.min(count, REAL_SITES.length));
}
