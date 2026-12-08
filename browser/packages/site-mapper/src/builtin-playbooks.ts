// Playbooks for sites everyone uses: the direct addresses of their pages (so a run opens the
// page it needs instead of clicking through the home feed) and the keyboard shortcuts that do
// the common things. Each playbook is two things in the one site-skill system: an `open`
// built-in ability (site.run("open", {to, params})) and a few lines in the site's brief. Adding
// a site is one entry here; a user's own site notes and abilities sit beside it and win.

export interface Playbook {
  /** The site's host; `anySubdomain` also matches team hosts (acme.atlassian.net). */
  site: string;
  anySubdomain?: boolean;
  /** Page name → address. `{name}` is filled from params (encoded); `{base}` is the site origin. */
  links: Record<string, string>;
  shortcuts: string[];
  tips: string[];
}

export const PLAYBOOKS: Playbook[] = [
  {
    site: "github.com",
    links: {
      home: "https://github.com/",
      notifications: "https://github.com/notifications",
      repo: "https://github.com/{owner}/{repo}",
      issues: "https://github.com/{owner}/{repo}/issues",
      issue: "https://github.com/{owner}/{repo}/issues/{number}",
      new_issue: "https://github.com/{owner}/{repo}/issues/new",
      pulls: "https://github.com/{owner}/{repo}/pulls",
      pull: "https://github.com/{owner}/{repo}/pull/{number}",
      pull_files: "https://github.com/{owner}/{repo}/pull/{number}/files",
      file: "https://github.com/{owner}/{repo}/blob/{ref}/{path}",
      search: "https://github.com/search?q={query}&type={type}",
    },
    shortcuts: [
      "/ search",
      "g n notifications",
      "g i issues",
      "g p pull requests",
      "c new issue",
      "y permalink",
      ". open github.dev",
    ],
    tips: ["Review a PR on its Files changed page", "Cite files by permalink (y)"],
  },
  {
    site: "calendar.google.com",
    links: {
      day: "https://calendar.google.com/calendar/u/{account}/r/day",
      week: "https://calendar.google.com/calendar/u/{account}/r/week",
      month: "https://calendar.google.com/calendar/u/{account}/r/month",
      new_event:
        "https://calendar.google.com/calendar/u/{account}/r/eventedit?text={title}&dates={dates}&details={details}&location={location}",
      search: "https://calendar.google.com/calendar/u/{account}/r/search?q={query}",
    },
    shortcuts: [
      "c new event",
      "t today",
      "d day",
      "w week",
      "m month",
      "j/k next/previous",
      "/ search",
    ],
    tips: [
      "dates is YYYYMMDDTHHMMSS/YYYYMMDDTHHMMSS",
      "account is the authuser index (0 by default)",
    ],
  },
  {
    site: "drive.google.com",
    links: {
      home: "https://drive.google.com/drive/u/{account}/my-drive",
      recent: "https://drive.google.com/drive/u/{account}/recent",
      shared: "https://drive.google.com/drive/u/{account}/shared-with-me",
      folder: "https://drive.google.com/drive/u/{account}/folders/{id}",
      search: "https://drive.google.com/drive/u/{account}/search?q={query}",
      file: "https://drive.google.com/file/d/{id}/view",
    },
    shortcuts: [
      "/ search",
      "c create",
      "n new folder",
      "v preview",
      "Shift+t new doc",
      "Shift+s new sheet",
    ],
    tips: ["Read a Doc or Sheet with docs.google.com read_doc / read_sheet, no tab"],
  },
  {
    site: "docs.google.com",
    links: {
      doc: "https://docs.google.com/document/d/{id}/edit",
      new_doc: "https://docs.google.com/document/create",
      sheet: "https://docs.google.com/spreadsheets/d/{id}/edit",
      new_sheet: "https://docs.google.com/spreadsheets/create",
      slides: "https://docs.google.com/presentation/d/{id}/edit",
      new_slides: "https://docs.google.com/presentation/create",
      present: "https://docs.google.com/presentation/d/{id}/present",
      form: "https://docs.google.com/forms/d/{id}/edit",
      form_responses: "https://docs.google.com/forms/d/{id}/edit#responses",
      new_form: "https://docs.google.com/forms/create",
    },
    shortcuts: [
      "Ctrl/Cmd+Shift+H find and replace",
      "Ctrl/Cmd+/ all shortcuts",
      "Ctrl/Cmd+Alt+M comment",
      "Ctrl/Cmd+M new slide",
      "Ctrl/Cmd+Enter present",
    ],
    tips: ["read_doc, read_sheet and apply_diffs do these without clicking"],
  },
  {
    site: "mail.google.com",
    links: {
      inbox: "https://mail.google.com/mail/u/{account}/#inbox",
      search: "https://mail.google.com/mail/u/{account}/#search/{query}",
      compose:
        "https://mail.google.com/mail/u/{account}/?view=cm&fs=1&to={to}&su={subject}&body={body}",
      label: "https://mail.google.com/mail/u/{account}/#label/{label}",
    },
    shortcuts: [
      "c compose",
      "/ search",
      "e archive",
      "r reply",
      "a reply all",
      "f forward",
      "g i inbox",
      "Shift+i mark read",
    ],
    tips: [
      "unread reads the inbox with no tab",
      "Search operators: from: to: is:unread has:attachment after:YYYY/MM/DD",
    ],
  },
  {
    site: "youtube.com",
    links: {
      home: "https://www.youtube.com/",
      search: "https://www.youtube.com/results?search_query={query}",
      video: "https://www.youtube.com/watch?v={id}&t={seconds}s",
      channel: "https://www.youtube.com/@{handle}",
      subscriptions: "https://www.youtube.com/feed/subscriptions",
      history: "https://www.youtube.com/feed/history",
      watch_later: "https://www.youtube.com/playlist?list=WL",
    },
    shortcuts: [
      "k play/pause",
      "j/l back/forward 10 s",
      "c captions",
      "f full screen",
      "m mute",
      "Shift+n next",
      ", . frame step",
      "0-9 seek to 0-90%",
    ],
    tips: ["captions gives the transcript with no tab"],
  },
  {
    site: "linkedin.com",
    links: {
      feed: "https://www.linkedin.com/feed/",
      messaging: "https://www.linkedin.com/messaging/",
      notifications: "https://www.linkedin.com/notifications/?filter=all",
      invitations: "https://www.linkedin.com/mynetwork/invitation-manager/",
      sent_invitations: "https://www.linkedin.com/mynetwork/invitation-manager/sent/",
      people: "https://www.linkedin.com/search/results/people/?keywords={query}",
      jobs: "https://www.linkedin.com/jobs/search/?keywords={query}&location={location}",
      profile: "https://www.linkedin.com/in/{handle}/",
      company: "https://www.linkedin.com/company/{handle}/",
    },
    shortcuts: [],
    tips: [
      "Pace actions: LinkedIn limits fast connection requests and profile views",
      "profile reads a profile's top card",
    ],
  },
  {
    site: "notion.so",
    links: {
      home: "https://www.notion.so/",
      page: "https://www.notion.so/{id}",
    },
    shortcuts: [
      "Ctrl/Cmd+P search",
      "Ctrl/Cmd+N new page",
      "Ctrl/Cmd+Shift+L dark mode",
      "/ block menu",
      "Ctrl/Cmd+K link",
      "Ctrl/Cmd+[ back",
    ],
    tips: ["search and read_page work with no tab"],
  },
  {
    site: "airtable.com",
    links: {
      home: "https://airtable.com/",
      base: "https://airtable.com/{base}",
      table: "https://airtable.com/{base}/{table}/{view}",
      api_docs: "https://airtable.com/{base}/api/docs",
    },
    shortcuts: [
      "Ctrl/Cmd+K jump to base or table",
      "Shift+Space expand record",
      "Ctrl/Cmd+F find",
      "Space preview attachment",
    ],
    tips: ["Base ids start app, tables tbl, views viw"],
  },
  {
    site: "amazon.com",
    links: {
      search: "https://www.amazon.com/s?k={query}",
      product: "https://www.amazon.com/dp/{asin}",
      orders: "https://www.amazon.com/gp/css/order-history",
      cart: "https://www.amazon.com/gp/cart/view.html",
      returns: "https://www.amazon.com/gp/css/returns/homepage.html",
    },
    shortcuts: [],
    tips: ["Link to a product by /dp/<ASIN>", "Buying stays in the page, confirmed by the user"],
  },
  {
    site: "app.asana.com",
    links: {
      home: "https://app.asana.com/0/home",
      my_tasks: "https://app.asana.com/0/my-tasks",
      inbox: "https://app.asana.com/0/inbox",
      project: "https://app.asana.com/0/{project}/list",
      task: "https://app.asana.com/0/0/{task}/f",
      search: "https://app.asana.com/0/search?q={query}",
    },
    shortcuts: [
      "Tab+Q quick add",
      "Tab+/ search",
      "Ctrl/Cmd+Enter complete task",
      "Tab+M assign to me",
      "Ctrl/Cmd+/ all shortcuts",
    ],
    tips: [],
  },
  {
    site: "app.clickup.com",
    links: {
      home: "https://app.clickup.com/",
      task: "https://app.clickup.com/t/{task}",
      inbox: "https://app.clickup.com/{team}/inbox",
    },
    shortcuts: [
      "t new task",
      "Ctrl/Cmd+K search",
      "s sidebar",
      "q quick switch",
      "? all shortcuts",
    ],
    tips: ["Task links are /t/<id> on any workspace"],
  },
  {
    site: "atlassian.net",
    anySubdomain: true,
    links: {
      jira_issue: "{base}/browse/{key}",
      jira_search: "{base}/issues/?jql={jql}",
      jira_board: "{base}/jira/software/projects/{project}/boards/{board}",
      jira_new: "{base}/secure/CreateIssue!default.jspa",
      wiki_page: "{base}/wiki/spaces/{space}/pages/{id}",
      wiki_search: "{base}/wiki/search?text={query}",
      wiki_space: "{base}/wiki/spaces/{space}/overview",
    },
    shortcuts: [
      "Jira: c create, / search, g g go to, a assign, i assign to me, . actions",
      "Confluence: c create, / search, e edit, Shift+? all shortcuts",
    ],
    tips: ["JQL: project = X AND status != Done ORDER BY updated DESC"],
  },
  {
    site: "discord.com",
    links: {
      friends: "https://discord.com/channels/@me",
      dm: "https://discord.com/channels/@me/{channel}",
      channel: "https://discord.com/channels/{server}/{channel}",
      message: "https://discord.com/channels/{server}/{channel}/{message}",
    },
    shortcuts: [
      "Ctrl/Cmd+K quick switcher",
      "Alt+Up/Down channel",
      "Escape mark read",
      "Ctrl/Cmd+Shift+A server list",
      "Ctrl/Cmd+/ all shortcuts",
    ],
    tips: [],
  },
  {
    site: "linear.app",
    links: {
      inbox: "https://linear.app/{workspace}/inbox",
      my_issues: "https://linear.app/{workspace}/my-issues",
      issue: "https://linear.app/{workspace}/issue/{key}",
      team: "https://linear.app/{workspace}/team/{team}/active",
      new_issue: "https://linear.app/{workspace}/new?title={title}&description={description}",
    },
    shortcuts: [
      "c new issue",
      "Ctrl/Cmd+K command menu",
      "/ search",
      "a assign",
      "s status",
      "p priority",
      "l labels",
      "g i inbox",
    ],
    tips: [],
  },
  {
    site: "trello.com",
    links: {
      boards: "https://trello.com/",
      board: "https://trello.com/b/{id}",
      card: "https://trello.com/c/{id}",
      search: "https://trello.com/search?q={query}",
    },
    shortcuts: [
      "n new card",
      "/ search",
      "f filter",
      "q my cards",
      "e quick edit",
      "Space join card",
      "? all shortcuts",
    ],
    tips: ["Add .json to a board or card link to read it as data"],
  },
  {
    site: "slack.com",
    links: {
      client: "https://app.slack.com/client",
      channel: "https://app.slack.com/client/{team}/{channel}",
    },
    shortcuts: [
      "Ctrl/Cmd+K jump to",
      "Ctrl/Cmd+G search",
      "Alt+Up/Down channel",
      "Escape mark read",
      "Ctrl/Cmd+Shift+A unreads",
      "Ctrl/Cmd+/ all shortcuts",
    ],
    tips: [
      "api calls Slack's read methods (search.messages, conversations.history) on the user's login",
    ],
  },
];

const ALIASES: Record<string, string> = {
  "notion.com": "notion.so",
  "app.slack.com": "slack.com",
  "www.youtube.com": "youtube.com",
  "m.youtube.com": "youtube.com",
  "amazon.in": "amazon.com",
  "amazon.co.uk": "amazon.com",
};

/** The playbook for a host, and the origin its `{base}` fills in. */
export function playbookFor(host: string): { playbook: Playbook; base: string } | undefined {
  const key = ALIASES[host] ?? host;
  for (const playbook of PLAYBOOKS) {
    if (playbook.site === key) return { playbook, base: `https://${host}` };
    if (playbook.anySubdomain && key.endsWith("." + playbook.site))
      return { playbook, base: `https://${key}` };
  }
  return undefined;
}

/** Fills a link: params are encoded; `account` defaults to 0; empty `name=` pairs are dropped. */
export function playbookUrl(
  template: string,
  base: string,
  params: Record<string, unknown>,
): string {
  const missing: string[] = [];
  const filled = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (name === "base") return base;
    const value = params[name] ?? (name === "account" ? 0 : undefined);
    if (value === undefined || value === null || value === "") {
      missing.push(name);
      return "";
    }
    return name === "path"
      ? String(value).split("/").map(encodeURIComponent).join("/")
      : encodeURIComponent(String(value));
  });
  const [path, query] = filled.split("?");
  const required = missing.filter(
    (name) => !template.split("?")[1]?.includes(`{${name}}`) && name !== "seconds",
  );
  if (required.length)
    throw new Error(`INVALID_INPUT: this page needs params ${required.join(", ")}`);
  if (!query) return path ?? filled;
  const kept = query.split("&").filter((pair) => !/=$/.test(pair) && !/=s$/.test(pair));
  return kept.length ? `${path}?${kept.join("&")}` : (path ?? filled);
}

/** A few lines for the site's brief: pages it can open directly, and its shortcuts. */
export function playbookBrief(host: string): string {
  const found = playbookFor(host);
  if (!found) return "";
  const { playbook } = found;
  const lines = [
    `pages (site.run("open", {to, params})): ${Object.keys(playbook.links).join(", ")}`,
    playbook.shortcuts.length ? `shortcuts: ${playbook.shortcuts.join("; ")}` : "",
    ...playbook.tips,
  ];
  return lines.filter(Boolean).join("\n");
}
