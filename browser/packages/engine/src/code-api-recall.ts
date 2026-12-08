// browser.context(query, {sources, limit, since}): a zero-model lookup across the user's open tabs,
// history, bookmarks, downloads and new-tab top sites in one call. Each source runs on its own;
// one that fails (an optional permission not granted, an API missing) is left out and named in
// `missing` with a hint, so the others still answer.
export const RECALL_SOURCES = ["tabs", "history", "bookmarks", "downloads", "topSites"] as const;

export const browserRecallApi = `
var __recallSources = ${JSON.stringify(RECALL_SOURCES)};
function __recallTime(value) {
  if (value === undefined || value === null || value === '') return undefined;
  var time = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(time)) throw Error('INVALID_ARGUMENT: since must be ms or an ISO time');
  return time;
}
function __recallMatch(text, item) {
  if (!text) return true;
  var hay = ((item.title || '') + ' ' + (item.url || '') + ' ' + (item.filename || '')).toLowerCase();
  return text.toLowerCase().split(/\\s+/).filter(Boolean).every((word) => hay.includes(word));
}
function __recallAfter(since, value) {
  if (since === undefined) return true;
  var time = typeof value === 'number' ? value : Date.parse(String(value || ''));
  return Number.isFinite(time) && time >= since;
}
function __recallHint(source, error) {
  var message = String(error && error.message || error);
  if (/PERMISSION_NEEDED/.test(message)) return message.replace(/^.*PERMISSION_NEEDED:\\s*/, 'Grant it: ');
  return source + ' is unavailable: ' + message;
}
async function __recallTabs(text, opts) {
  var tabs = (await browser.tabs()).filter((tab) => tab.graftUi !== true && __recallMatch(text, tab));
  return tabs.map((tab) => ({id: tab.id, title: tab.title, url: tab.url, active: tab.active === true}));
}
async function __recallHistory(text, opts) {
  var span = opts.since === undefined ? {days: 365} : {since: opts.since};
  var items = await browser.history.search(text, {...span, max: opts.limit});
  return items.map((item) => ({title: item.title, url: item.url, lastVisit: item.lastVisit, visits: item.visits}));
}
async function __recallBookmarks(text, opts) {
  if (!text) return [];
  var items = await browser.bookmarks.search(text, {max: opts.limit});
  return items.filter((item) => item.url && __recallAfter(opts.since, item.added)).map((item) => ({title: item.title, url: item.url}));
}
async function __recallDownloads(text, opts) {
  var items = await browser.downloads.list(text, {max: opts.limit});
  return items.filter((item) => __recallAfter(opts.since, item.started)).map((item) => ({filename: item.filename, url: item.url, state: item.state, started: item.started, exists: item.exists}));
}
async function __recallTop(text, opts) {
  return (await browser.topSites()).filter((site) => __recallMatch(text, site));
}
var __recallReaders = {tabs: __recallTabs, history: __recallHistory, bookmarks: __recallBookmarks, downloads: __recallDownloads, topSites: __recallTop};
function __recallOptions(options) {
  var wanted = Array.isArray(options.sources) && options.sources.length ? options.sources.map(String) : __recallSources;
  var unknown = wanted.filter((name) => !__recallSources.includes(name));
  if (unknown.length) throw Error('INVALID_ARGUMENT: unknown sources ' + unknown.join(', ') + '; use ' + __recallSources.join(', '));
  var limit = Math.max(1, Math.min(100, Math.floor(Number(options.limit) || 20)));
  return {sources: wanted, limit, since: __recallTime(options.since)};
}
async function __recall(query, options = {}) {
  var text = String(query || '').trim();
  var opts = __recallOptions(options);
  var settled = await Promise.all(opts.sources.map((name) =>
    Promise.resolve().then(() => __recallReaders[name](text, opts)).then(
      (items) => ({name, items: items.slice(0, opts.limit)}),
      (error) => ({name, hint: __recallHint(name, error)}))));
  var results = {};
  var missing = [];
  for (var entry of settled) {
    if (entry.hint) missing.push({source: entry.name, hint: entry.hint});
    else results[entry.name] = entry.items;
  }
  return {query: text, results, ...(missing.length ? {missing} : {})};
}
`;
