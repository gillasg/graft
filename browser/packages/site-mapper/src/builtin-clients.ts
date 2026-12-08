// Built-in site clients: ordinary abilities that read a site the user is signed in to, on their
// own login. Most need no tab (browser.fetch carries the user's cookies); the few that need the
// page's own token open one tab and say so. A stored ability of the same name replaces any of
// these, and any other site gets its own with saveAbility. The code is written for each call
// from the inputs (as data, never spliced by hand). No regex in the generated code uses a
// backslash: the code travels inside strings.

type Inputs = Record<string, unknown>;

export interface ClientBuiltin {
  site: string;
  name: string;
  description: string;
  inputs: Record<string, unknown>;
  required: string[];
  kind?: "write";
  outputs?: Record<string, unknown>;
  code: (inputs: Inputs) => string;
}

const json = (value: unknown): string => JSON.stringify(value);

function need(inputs: Inputs, key: string, what: string): string {
  const value = String(inputs[key] ?? "").trim();
  if (!value) throw new Error(`INVALID_INPUT: needs ${key} (${what})`);
  return value;
}

/** A Google file id from an id or any docs.google.com link. */
export function googleFileId(value: string): string {
  const match = /\/d\/([A-Za-z0-9_-]{10,})/.exec(value);
  const id = match?.[1] ?? value.trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(id))
    throw new Error("INVALID_INPUT: pass a Google file id or its docs.google.com link");
  return id;
}

/** A YouTube video id from an id or any YouTube link. */
export function youtubeId(value: string): string {
  const text = value.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const match = /(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/.exec(text);
  if (!match?.[1]) throw new Error("INVALID_INPUT: pass a YouTube link or an 11-character id");
  return match[1];
}

const account = (inputs: Inputs): number => {
  const value = Number(inputs.account ?? 0);
  return Number.isSafeInteger(value) && value >= 0 && value < 10 ? value : 0;
};

const ACCOUNT_INPUT = {
  account: { type: "number", description: "Google account index (authuser), default 0" },
};

function gmailUnread(inputs: Inputs): string {
  const label = String(inputs.label ?? "").replace(/[^A-Za-z0-9_ -]/g, "");
  const url = `https://mail.google.com/mail/u/${account(inputs)}/feed/atom/${encodeURIComponent(label)}`;
  return `async () => {
  const answer = await browser.fetch(${json(url)}, { as: "text" });
  const text = String(answer.text || "");
  if (answer.status === 401 || !text.includes("<feed")) throw Error("SIGNED_OUT: sign in to mail.google.com");
  const pick = (block, tag) => { const m = new RegExp("<" + tag + "[^>]*>([^<]*)</" + tag + ">").exec(block); return m ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'") : ""; };
  const link = (block) => { const m = /<link[^>]*href="([^"]+)"/.exec(block); return m ? m[1].replace(/&amp;/g, "&") : ""; };
  const entries = text.split("<entry>").slice(1).map((block) => ({
    subject: pick(block, "title"), snippet: pick(block, "summary"), from: pick(block, "name"),
    email: pick(block, "email"), at: pick(block, "issued") || pick(block, "modified"), url: link(block),
  }));
  return { unread: Number(pick(text, "fullcount")) || entries.length, messages: entries };
}`;
}

function docsRead(inputs: Inputs): string {
  const id = googleFileId(need(inputs, "doc", "a doc id or link"));
  const format = inputs.format === "txt" ? "txt" : "md";
  const base = `https://docs.google.com/document/d/${id}/export?format=`;
  return `async () => {
  let answer = await browser.fetch(${json(base + format)}, { as: "text" });
  if (answer.status >= 400 && ${json(format)} === "md") answer = await browser.fetch(${json(base + "txt")}, { as: "text" });
  if (answer.status >= 400) throw Error("DOC_UNAVAILABLE: HTTP " + answer.status + " (signed out, or no access to this doc)");
  return { doc: ${json(id)}, text: String(answer.text || "") };
}`;
}

interface Diff {
  find: string;
  replace: string;
}

function diffsOf(inputs: Inputs): Diff[] {
  const diffs = Array.isArray(inputs.diffs) ? inputs.diffs : [];
  const clean = diffs
    .map((item) => item as { find?: unknown; replace?: unknown })
    .filter((item) => typeof item?.find === "string" && item.find)
    .map((item) => ({ find: String(item.find), replace: String(item.replace ?? "") }));
  if (!clean.length) throw new Error("INVALID_INPUT: diffs is [{find, replace}, …]");
  return clean.slice(0, 50);
}

function docsApplyDiffs(inputs: Inputs): string {
  const id = googleFileId(need(inputs, "doc", "a doc id or link"));
  const diffs = diffsOf(inputs);
  const exportUrl = `https://docs.google.com/document/d/${id}/export?format=txt`;
  return `async (page) => {
  const diffs = ${json(diffs)};
  const read = async () => String((await browser.fetch(${json(exportUrl)}, { as: "text" })).text || "");
  const before = await read();
  page = await browser.openTab(${json(`https://docs.google.com/document/d/${id}/edit`)}, { newTab: true });
  await page.waitForTimeout(2500);
  const applied = [], skipped = [];
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  for (const diff of diffs) {
    if (!before.includes(diff.find)) { skipped.push({ find: diff.find, reason: "not in the doc" }); continue; }
    await page.keyboard.press(mac ? "Meta+Shift+H" : "Control+Shift+H");
    const dialog = page.getByRole("dialog").last();
    await dialog.waitFor({ timeout: 8000 });
    const boxes = dialog.getByRole("textbox");
    await boxes.nth(0).fill(diff.find);
    await boxes.nth(1).fill(diff.replace);
    await dialog.getByRole("button", { name: /replace all/i }).click();
    await page.waitForTimeout(600);
    await page.keyboard.press("Escape");
    applied.push(diff.find);
  }
  await page.waitForTimeout(2500);
  const after = await read();
  const unverified = diffs.filter((d) => applied.includes(d.find) && (after.includes(d.find) && !d.replace.includes(d.find))).map((d) => ({ via: "export", reason: "still finds: " + d.find.slice(0, 60) }));
  return { doc: ${json(id)}, applied, skipped, ...(unverified.length ? { unverified } : {}) };
}`;
}

function sheetsRead(inputs: Inputs): string {
  const id = googleFileId(need(inputs, "sheet", "a spreadsheet id or link"));
  const url = new URL(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq`);
  url.searchParams.set("tqx", "out:csv");
  if (typeof inputs.tab === "string" && inputs.tab) url.searchParams.set("sheet", inputs.tab);
  if (typeof inputs.range === "string" && inputs.range) url.searchParams.set("range", inputs.range);
  return `async () => {
  const answer = await browser.fetch(${json(url.toString())}, { as: "text" });
  const text = String(answer.text || "");
  if (answer.status >= 400 || text.trimStart().startsWith("<")) throw Error("SHEET_UNAVAILABLE: HTTP " + answer.status + " (signed out, or no access to this sheet)");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; continue; }
    if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === String.fromCharCode(10)) { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== String.fromCharCode(13)) cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return { sheet: ${json(id)}, rows: rows.length, matrix: rows };
}`;
}

function accountsList(): string {
  return `async () => ({ accounts: await browser.identity.accounts() })`;
}

function peopleSearch(inputs: Inputs): string {
  const query = need(inputs, "query", "a name, email or phone");
  const url = `https://contacts.google.com/u/${account(inputs)}/search/${encodeURIComponent(query)}`;
  return `async (page) => {
  page = await browser.openTab(${json(url)}, { newTab: true });
  await page.waitForTimeout(2500);
  const read = await page.read({ max: 20000 });
  return { query: ${json(query)}, url: read.url, text: read.markdown };
}`;
}

const YT_CLIENT = { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 30 };

function youtubeCaptions(inputs: Inputs): string {
  const id = youtubeId(need(inputs, "url", "a YouTube link or id"));
  const lang = typeof inputs.lang === "string" ? inputs.lang : "";
  return `async () => {
  const player = await browser.fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST", asOrigin: true,
    headers: { "content-type": "application/json", "x-youtube-client-name": "3", "x-youtube-client-version": ${json(YT_CLIENT.clientVersion)} },
    json: { videoId: ${json(id)}, context: { client: { ...${json(YT_CLIENT)}, hl: "en" } } },
  });
  const data = player.json || {};
  const tracks = (((data.captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks) || [];
  if (!tracks.length) return { video: ${json(id)}, title: (data.videoDetails || {}).title, tracks: [], segments: [], text: "", note: "no captions offered" };
  const wanted = ${json(lang)};
  const track = tracks.find((t) => wanted && t.languageCode === wanted) || tracks.find((t) => t.kind !== "asr") || tracks[0];
  const url = String(track.baseUrl).replace(/&fmt=[a-z0-9]+/, "") + "&fmt=json3";
  const body = (await browser.fetch(url)).json || {};
  const segments = (body.events || []).filter((e) => e.segs).map((e) => ({ start: (e.tStartMs || 0) / 1000, dur: (e.dDurationMs || 0) / 1000, text: e.segs.map((s) => s.utf8 || "").join("").trim() })).filter((s) => s.text);
  return { video: ${json(id)}, title: (data.videoDetails || {}).title, lang: track.languageCode, auto: track.kind === "asr", tracks: tracks.map((t) => ({ lang: t.languageCode, auto: t.kind === "asr" })), segments, text: segments.map((s) => s.text).join(" ") };
}`;
}

/** Slack's read methods only: the ability is a read. */
export const SLACK_READS =
  /^(conversations\.(list|history|replies|info|members)|users\.(list|info|lookupByEmail)|search\.(messages|files|all)|team\.info|bookmarks\.list|pins\.list|reactions\.list|stars\.list)$/;

function slackApi(inputs: Inputs): string {
  const method = need(inputs, "method", "a Slack Web API read method");
  if (!SLACK_READS.test(method))
    throw new Error(
      "INVALID_INPUT: only read methods (conversations.history, search.messages, users.info…); do writes in the page",
    );
  const params = inputs.params && typeof inputs.params === "object" ? inputs.params : {};
  return `async (page) => {
  page = await browser.openTab("https://app.slack.com/client", { newTab: true });
  await page.waitForTimeout(2500);
  return await page.evaluate(async ({ method, params }) => {
    const config = JSON.parse(localStorage.getItem("localConfig_v2") || "{}");
    const team = (config.teams || {})[config.lastActiveTeamId] || Object.values(config.teams || {})[0];
    if (!team || !team.token) throw Error("SIGNED_OUT: sign in to app.slack.com");
    const form = new FormData();
    form.set("token", team.token);
    for (const [key, value] of Object.entries(params)) form.set(key, typeof value === "string" ? value : JSON.stringify(value));
    const answer = await (await fetch(team.url.replace(/[/]$/, "") + "/api/" + method, { method: "POST", body: form, credentials: "include" })).json();
    if (!answer.ok) throw Error("SLACK_ERROR: " + method + ": " + answer.error);
    return { team: team.name, ...answer };
  }, { method: ${json(method)}, params: ${json(params)} });
}`;
}

const NOTION_HEADERS = { asOrigin: true, headers: { "content-type": "application/json" } };

function notionSearch(inputs: Inputs): string {
  const query = need(inputs, "query", "what to find");
  const limit = Math.min(Math.max(Number(inputs.limit) || 20, 1), 100);
  return `async () => {
  const post = async (path, body) => {
    const answer = await browser.fetch("https://www.notion.so/api/v3/" + path, { method: "POST", ...${json(NOTION_HEADERS)}, json: body });
    if (answer.status === 401) throw Error("SIGNED_OUT: sign in to notion.so");
    if (answer.status >= 400) throw Error("NOTION_ERROR: " + path + " HTTP " + answer.status);
    return answer.json || {};
  };
  const spaces = await post("getSpaces", {});
  const ids = [];
  for (const user of Object.values(spaces)) for (const id of Object.keys((user && user.space) || {})) ids.push(id);
  const results = [];
  for (const spaceId of ids.slice(0, 5)) {
    const found = await post("search", { type: "BlocksInSpace", query: ${json(query)}, spaceId, limit: ${limit}, source: "quick_find", sort: { field: "relevance" },
      filters: { isDeletedOnly: false, excludeTemplates: true, navigableBlockContentOnly: true, requireEditPermissions: false, ancestors: [], createdBy: [], editedBy: [], lastEditedTime: {}, createdTime: {}, inTeams: [] } });
    const blocks = ((found.recordMap || {}).block) || {};
    for (const hit of found.results || []) {
      const block = (blocks[hit.id] || {}).value || {};
      const title = (((block.properties || {}).title) || []).map((part) => part[0]).join("") || hit.highlight && hit.highlight.title || "";
      results.push({ id: hit.id, title, url: "https://www.notion.so/" + hit.id.replace(/-/g, ""), space: spaceId });
    }
  }
  return { query: ${json(query)}, results: results.slice(0, ${limit}) };
}`;
}

/** A Notion page id (dashed) from an id or a notion.so link. */
export function notionPageId(value: string): string {
  const hex = /([0-9a-f]{32})(?:[?#].*)?$/i.exec(value.replace(/-/g, ""))?.[1];
  if (!hex) throw new Error("INVALID_INPUT: pass a Notion page link or its 32-character id");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function notionRead(inputs: Inputs): string {
  const id = notionPageId(need(inputs, "page", "a Notion page link or id"));
  return `async () => {
  const answer = await browser.fetch("https://www.notion.so/api/v3/loadPageChunk", { method: "POST", ...${json(NOTION_HEADERS)},
    json: { pageId: ${json(id)}, limit: 200, cursor: { stack: [] }, chunkNumber: 0, verticalColumns: false } });
  if (answer.status === 401) throw Error("SIGNED_OUT: sign in to notion.so");
  if (answer.status >= 400) throw Error("NOTION_ERROR: HTTP " + answer.status);
  const blocks = (((answer.json || {}).recordMap || {}).block) || {};
  const text = (block) => (((block.properties || {}).title) || []).map((part) => part[0]).join("");
  const page = (blocks[${json(id)}] || {}).value || {};
  const lines = (page.content || []).map((child) => (blocks[child] || {}).value).filter(Boolean).map((b) => ({ type: b.type, text: text(b) }));
  return { page: ${json(id)}, title: text(page), blocks: lines, text: lines.map((l) => l.text).filter(Boolean).join(String.fromCharCode(10)) };
}`;
}

function linkedinProfile(inputs: Inputs): string {
  const raw = need(inputs, "profile", "a linkedin.com/in/ link or the handle");
  const handle = /\/in\/([^/?#]+)/.exec(raw)?.[1] ?? raw.replace(/^@/, "");
  if (!/^[A-Za-z0-9%_-]{2,100}$/.test(handle))
    throw new Error("INVALID_INPUT: a linkedin.com/in/ link or handle");
  return `async (page) => {
  page = await browser.openTab("https://www.linkedin.com/feed/", { newTab: true });
  await page.waitForTimeout(2000);
  return await page.evaluate(async (handle) => {
    const csrf = (document.cookie.split("; ").find((c) => c.startsWith("JSESSIONID=")) || "").slice(11).replace(/"/g, "");
    if (!csrf) throw Error("SIGNED_OUT: sign in to linkedin.com");
    const response = await fetch("/voyager/api/identity/dash/profiles?q=memberIdentity&memberIdentity=" + encodeURIComponent(handle) + "&decorationId=com.linkedin.voyager.dash.deco.identity.profile.WebTopCardCore-16", { headers: { "csrf-token": csrf, "x-restli-protocol-version": "2.0.0", accept: "application/vnd.linkedin.normalized+json+2.1" }, credentials: "include" });
    if (!response.ok) throw Error("LINKEDIN_ERROR: HTTP " + response.status);
    const body = await response.json();
    const person = (body.included || []).find((item) => item.publicIdentifier === handle) || {};
    return { handle, url: "https://www.linkedin.com/in/" + handle + "/", firstName: person.firstName, lastName: person.lastName, headline: person.headline, location: person.geoLocation && person.geoLocation.geo && person.geoLocation.geo.defaultLocalizedName };
  }, ${json(decodeURIComponent(handle))});
}`;
}

const TEXT = { type: "object", properties: { text: { type: "string" } } };

export const CLIENT_BUILTINS: ClientBuiltin[] = [
  {
    site: "mail.google.com",
    name: "unread",
    description: "Unread Gmail messages (subject, sender, snippet, link), no tab.",
    inputs: {
      label: { type: "string", description: "A label (default the inbox)" },
      ...ACCOUNT_INPUT,
    },
    required: [],
    outputs: { type: "object", properties: { unread: { type: "number" }, messages: {} } },
    code: gmailUnread,
  },
  {
    site: "docs.google.com",
    name: "read_doc",
    description: "A Google Doc's text as Markdown (or txt), no tab.",
    inputs: {
      doc: { type: "string", description: "Doc id or link" },
      format: { enum: ["md", "txt"], description: "md (default) or txt" },
    },
    required: ["doc"],
    outputs: TEXT,
    code: docsRead,
  },
  {
    site: "docs.google.com",
    name: "apply_diffs",
    kind: "write",
    description:
      "Edit a Google Doc with [{find, replace}] through its own Find and replace (opens the doc), checked against the exported text after.",
    inputs: {
      doc: { type: "string", description: "Doc id or link" },
      diffs: { type: "array", items: { type: "object" }, description: "[{find, replace}]" },
    },
    required: ["doc", "diffs"],
    outputs: { type: "object", properties: { applied: { type: "array" }, skipped: {} } },
    code: docsApplyDiffs,
  },
  {
    site: "docs.google.com",
    name: "read_sheet",
    description: "A Google Sheet (a tab, a range) as a matrix of cells, no tab.",
    inputs: {
      sheet: { type: "string", description: "Spreadsheet id or link" },
      tab: { type: "string", description: "Tab name (default the first)" },
      range: { type: "string", description: "A1 range, e.g. A1:D50" },
    },
    required: ["sheet"],
    outputs: { type: "object", properties: { matrix: { type: "array" } } },
    code: sheetsRead,
  },
  {
    site: "accounts.google.com",
    name: "accounts",
    description: "The Google accounts signed in on this browser, in authuser order; no tab.",
    inputs: {},
    required: [],
    outputs: { type: "object", properties: { accounts: { type: "array" } } },
    code: accountsList,
  },
  {
    site: "contacts.google.com",
    name: "search",
    description: "Find people in Google Contacts by name, email or phone (opens Contacts).",
    inputs: { query: { type: "string", description: "Name, email or phone" }, ...ACCOUNT_INPUT },
    required: ["query"],
    outputs: TEXT,
    code: peopleSearch,
  },
  {
    site: "youtube.com",
    name: "captions",
    description:
      "A YouTube video's captions with timestamps (YouTube's Android player answer), no tab.",
    inputs: {
      url: { type: "string", description: "Video link or id" },
      lang: { type: "string", description: "Language code (default: the video's own)" },
    },
    required: ["url"],
    outputs: { type: "object", properties: { segments: { type: "array" }, text: {} } },
    code: youtubeCaptions,
  },
  {
    site: "slack.com",
    name: "api",
    description:
      "Call a Slack Web API read method (conversations.history, search.messages, users.info…) on the user's workspace login (opens Slack).",
    inputs: {
      method: { type: "string", description: "A read method, e.g. search.messages" },
      params: { type: "object", description: "The method's arguments, e.g. {query}" },
    },
    required: ["method"],
    code: slackApi,
  },
  {
    site: "notion.so",
    name: "search",
    description: "Search the user's Notion workspaces (pages, with links), no tab.",
    inputs: {
      query: { type: "string", description: "What to find" },
      limit: { type: "number", description: "Most results (default 20)" },
    },
    required: ["query"],
    outputs: { type: "object", properties: { results: { type: "array" } } },
    code: notionSearch,
  },
  {
    site: "notion.so",
    name: "read_page",
    description: "A Notion page's blocks and text, no tab.",
    inputs: { page: { type: "string", description: "Page link or id" } },
    required: ["page"],
    outputs: TEXT,
    code: notionRead,
  },
  {
    site: "linkedin.com",
    name: "profile",
    description: "A LinkedIn profile's name, headline and location (opens LinkedIn).",
    inputs: { profile: { type: "string", description: "linkedin.com/in/ link or handle" } },
    required: ["profile"],
    code: linkedinProfile,
  },
];
