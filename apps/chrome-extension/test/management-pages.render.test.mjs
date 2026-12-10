import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AbilitiesPanel,
  SiteFacts,
  SiteSkillSection,
  SitesPage,
  siteEntries,
  siteSummary,
} from "@graft/ui";

// A real render of the two management pages: server-rendered React with a fixture snapshot, so a
// broken prop, a missing import or a template that throws fails here, not only in the browser.

const chat = {
  chatId: "11111111-1111-4111-8111-111111111111",
  title: "Test chat",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  archived: false,
  pinned: false,
  origin: "user",
  messageCount: 0,
};

const snapshot = {
  chats: [chat],
  routines: [],
  pins: [],
  capabilityRevision: 0,
  capabilities: [],
  resources: null,
  resourceError: null,
  signIn: { provider: null, state: "not_set_up" },
  abilities: [
    {
      name: "Daily prices",
      site: "shop.example",
      kind: "read",
      ways: ["api", "page"],
      description: "Reads three shops",
      updatedAt: new Date().toISOString(),
      inputs: [{ name: "query", required: true }],
      stats: { runs: 2, failures: 0, lastOkAt: new Date().toISOString() },
      running: false,
    },
    {
      name: "export_rows",
      site: "shop.example",
      kind: "read",
      ways: ["script"],
      sources: [{ runtime: "page", code: "return document.querySelector('#rows')" }],
      inputs: [],
      stats: { runs: 0, failures: 0 },
      updatedAt: new Date().toISOString(),
    },
  ],
  sites: [
    {
      site: "shop.example",
      operations: 12,
      updatedAt: new Date().toISOString(),
      health: "ok",
      session: true,
      sessionAccount: "test@example.com",
      sessionSavedAt: new Date().toISOString(),
      recording: false,
      suggestions: ["Add a search operation"],
      skillText: "# shop.example\n\nSearch with the box at input[name=q]; results are rows.",
      notes: [{ kind: "selector", key: "search", value: "input[name=q]" }],
      abilities: [
        {
          name: "search",
          site: "shop.example",
          kind: "read",
          ways: ["api"],
          inputs: [{ name: "q", required: false }],
          stats: { runs: 1, failures: 0 },
          updatedAt: new Date().toISOString(),
        },
      ],
    },
  ],
  lastAction: { ok: true, at: new Date().toISOString(), message: "Exported to /tmp/x.json" },
};

const props = {
  section: "skills",
  snapshot,
  selectedChatId: chat.chatId,
  loading: false,
  error: "",
  connectionLabel: "Connected",
  theme: "dark",
  onRefresh: () => undefined,
  onSelectChat: () => undefined,
  onOpenChat: () => undefined,
  onAction: () => undefined,
  onTheme: () => undefined,
};

test("the Abilities list renders abilities, inputs, how often they worked and Run", () => {
  const html = renderToStaticMarkup(createElement(AbilitiesPanel, props));
  assert.match(html, /Daily prices/);
  assert.match(html, /Reads three shops/);
  assert.match(html, /query/);
  assert.match(html, />Works</);
  assert.match(html, />Run</);
  assert.match(html, /Exported to \/tmp\/x\.json/);
});

test("the Sites page lists every site with what Graft can do, the account and rules", () => {
  const html = renderToStaticMarkup(
    createElement(SitesPage, { ...props, section: "sites", blockedSites: ["bad.example"] }),
  );
  assert.match(html, /shop\.example/);
  // The account handle lives in Site detail only, never on the row.
  assert.doesNotMatch(html, /test@example\.com/);
  assert.match(html, /bad\.example/);
  assert.match(html, /Blocked/);
});

test("code ways are marked with their source, and site notes render as facts", () => {
  const html = renderToStaticMarkup(createElement(AbilitiesPanel, props));
  assert.match(html, /data-code="true"/);
  assert.match(html, /Page code/);
  assert.match(html, /querySelector/);
  assert.match(html, /#rows/);
  const notes = renderToStaticMarkup(createElement(SiteFacts, { notes: snapshot.sites[0].notes }));
  assert.match(notes, /aria-label="Site notes"/);
  assert.match(notes, /selector/);
  assert.match(notes, /search/);
  assert.match(notes, /input\[name=q\]/);
});

test("clicking a site shows its actual saved skill text, not just counts", () => {
  globalThis.location = { hash: "#sites?host=shop.example", search: "" };
  try {
    const html = renderToStaticMarkup(createElement(SitesPage, { ...props, section: "sites" }));
    assert.match(html, /class="site-skill-text"/);
    assert.match(html, /Search with the box at input\[name=q\]; results are rows\./);
  } finally {
    delete globalThis.location;
  }
  const empty = renderToStaticMarkup(createElement(SiteSkillSection, {}));
  assert.match(empty, /No saved skill text for this site yet/);
  assert.doesNotMatch(empty, /site-skill-text/);
});

test("a site's entry joins its mapped API, routines and block rule", () => {
  const entries = siteEntries(
    snapshot.sites,
    ["bad.example"],
    [{ routineId: "r", sites: ["shop.example"], title: "Price" }],
  );
  assert.deepEqual(
    entries.map((entry) => entry.host),
    ["bad.example", "shop.example"],
  );
  assert.equal(entries[1].routines.length, 1);
  assert.match(siteSummary(entries[1]), /1 watch\b/);
  assert.equal(siteSummary(entries[0]), "Blocked");
});
