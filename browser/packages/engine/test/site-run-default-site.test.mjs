// A scheduled routine check has no tab open. site.run(name, inputs) used to throw SITE_UNKNOWN
// there; a one-site check now starts with its site as the default, and site(host).run names it.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { browserSitesApi } from "../dist/code-api-sites.js";

function loadSite(defaultSite) {
  const calls = [];
  const context = vm.createContext({
    console: { log: () => undefined },
    __call: async (request) => {
      calls.push(request);
      return { result: { items: [1] }, via: "api", tried: [] };
    },
    URL,
    __lastTarget: undefined,
  });
  if (defaultSite) context.__graftDefaultSite = defaultSite;
  vm.runInContext(browserSitesApi, context);
  return { site: vm.runInContext("site", context), calls };
}

const runSites = (calls) => calls.map((call) => call.abilityRun?.site);

test("with no tab and no default, site.run names how to pass the site", async () => {
  const { site } = loadSite();
  await assert.rejects(
    site.run("top", {}),
    /SITE_UNKNOWN: name the site: site\.run\(name, inputs, \{site/,
  );
});

test("a one-site routine check runs site.run without naming its site", async () => {
  const { site, calls } = loadSite("reddit.com");
  const outcome = await site.run("subreddit-top-week", { sub: "x" });
  assert.equal(outcome.ok, true);
  assert.deepEqual([...new Set(runSites(calls))], ["reddit.com"]);
});

test("site(host).run and {site} name the site explicitly, over any default", async () => {
  const { site, calls } = loadSite("reddit.com");
  await site("github.com").run("repo-stats", {});
  await site.run("repo-stats", {}, { site: "https://www.screener.in/x" });
  assert.deepEqual([...new Set(runSites(calls))], ["github.com", "screener.in"]);
  assert.equal(typeof site.someAbility, "function", "site.<name>(inputs) still works");
  assert.equal(site.then, undefined, "site is not a thenable");
});
