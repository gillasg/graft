import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MANAGE_NAV, viewFromRoute } from "../dist/manage-nav.js";
import { NewTabHome } from "../dist/home-surface.js";
import { SiteSkillSection } from "../dist/management-sites.js";

// The Manage diet: four top-level tabs, no Automations surface, providers isolated on their
// own tab, browser/privacy consolidated, and the site skill shown as readable text.

const store = new Map();
function stubBrowser(search = "") {
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  globalThis.location = { search, hash: "" };
}

function unstubBrowser() {
  delete globalThis.localStorage;
  delete globalThis.location;
}

const baseProps = {
  chats: [],
  modelCatalog: null,
  developmentFixture: false,
  catalogOpen: false,
  connectionLabel: "Connected",
  openChatIds: new Set(),
  catalogResults: [],
  managementSnapshot: null,
  managementLoading: false,
  managementError: "",
  managementSelectedChatId: "",
  theme: "dark",
  onManagementLoad() {},
  onManagementRefresh() {},
  onManagementSelectChat() {},
  onManagementOpenChat() {},
  onManagementAction() {},
  onTheme() {},
  onAsk() {},
  onNewChat() {},
  onOpenChat() {},
  onCatalog() {},
};

const modelAccounts = {
  state: {
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        methods: [{ type: "api_key", label: "Anthropic API key", subscription: false }],
        connected: true,
        connection: { type: "api_key", stored: true },
      },
    ],
    models: [{ provider: "anthropic", id: "claude-test", name: "Claude Test" }],
  },
  flow: null,
  error: "",
  onShow() {},
  onHide() {},
  onStart() {},
  onAnswer() {},
  onCancel() {},
  onCloseFlow() {},
  onSignOut() {},
  onDefaultModel() {},
  onOpenUrl() {},
};

function manageAt(view, extra = {}) {
  stubBrowser(`?view=${view}`);
  try {
    return renderToStaticMarkup(createElement(NewTabHome, { ...baseProps, ...extra }));
  } finally {
    unstubBrowser();
  }
}

test("Manage has exactly the four diet tabs, in order", () => {
  assert.deepEqual(
    MANAGE_NAV.map((item) => [item.view, item.label]),
    [
      ["providers", "Providers & API Keys"],
      ["browser", "Browser & Privacy"],
      ["sites", "Sites"],
      ["health", "Setup / Health"],
    ],
  );
});

test("old Automations links land on Sites, never an automations view", () => {
  for (const route of ["automations", "routines", "watchers", "watches", "schedules", "snipers"])
    assert.equal(viewFromRoute(route), "sites", route);
  assert.notEqual(viewFromRoute("automations"), "automations");
});

test("the Providers tab is isolated: models only, no browser or health settings", () => {
  const html = manageAt("providers", { modelAccounts });
  assert.match(html, /Providers &amp; API Keys/);
  assert.match(html, /Anthropic/);
  assert.match(html, /API keys/);
  assert.doesNotMatch(html, /Setup &amp; Chrome Readiness/);
  assert.doesNotMatch(html, /Agent tabs/);
  assert.doesNotMatch(html, /Hide Graft/);
});

test("Browser & Privacy consolidates tab placement, the pill and the cursor; providers stay out", () => {
  const html = manageAt("browser", {
    modelAccounts,
    privacy: {
      state: { privateNetwork: false, ports: [], neverSave: [] },
      onPrivateNetwork() {},
      onPorts() {},
      onNeverSaveRemove() {},
      onTabPlacement() {},
    },
  });
  assert.match(html, /Browser &amp; Privacy/);
  assert.match(html, /Agent tabs/);
  assert.match(html, /Open background tabs in a separate window/);
  assert.match(html, /Hide Graft&#x27;s cursor/);
  assert.match(html, /Handle with Graft/);
  assert.match(html, /Privacy/);
  // No provider sign-in surface and no pruned toggles on this tab.
  assert.doesNotMatch(html, /Sign in with an account/);
  assert.doesNotMatch(html, /Record agent tabs/);
  assert.doesNotMatch(html, /Show again/);
});

test("Setup / Health hosts readiness and the helper, not provider keys", () => {
  const html = manageAt("health", { modelAccounts });
  assert.match(html, /Setup \/ Health/);
  assert.match(html, /Setup &amp; Chrome Readiness/);
  assert.match(html, /Helper app/);
  assert.doesNotMatch(html, /Sign in with an account/);
});

test("no Automations entry point in the rendered Manage sidebar or palette surface", () => {
  const html = manageAt("sites", { modelAccounts });
  assert.doesNotMatch(html, />Automations</);
  assert.doesNotMatch(html, /manage-automations-link/);
});

test("site skill text renders as readable text, with an honest empty state", () => {
  const saved = renderToStaticMarkup(
    createElement(SiteSkillSection, {
      skillText: "# accounts.google.com\n\nUse the sign-in form; never ask for the password.\n",
    }),
  );
  assert.match(saved, /class="site-skill-text"/);
  assert.match(saved, /accounts\.google\.com/);
  assert.match(saved, /never ask for the password/);

  for (const empty of [undefined, "", "   "]) {
    const html = renderToStaticMarkup(createElement(SiteSkillSection, { skillText: empty }));
    assert.match(html, /No saved skill text for this site yet/);
    assert.doesNotMatch(html, /site-skill-text/);
  }
});
