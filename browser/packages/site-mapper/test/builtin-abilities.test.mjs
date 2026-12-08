// Built-in abilities: listed on their sites, replaced by a stored one of the same name, and the
// code written for each call parses, carries the inputs as data and says what it applied.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const home = await mkdtemp(join(tmpdir(), "builtin-abilities-"));
process.env.SITE_TO_API_HOME = home;
const { builtinAbilities, builtinSites, listAbilities, saveAbility, abilityPlan } =
  await import("../dist/index.js");

const parses = (code) => new Function(`return (${code});`);

test("AI sites and X have their built-in abilities", async () => {
  assert.deepEqual(
    (await listAbilities("chatgpt.com")).map((ability) => ability.name),
    ["ask"],
  );
  const gemini = builtinAbilities("https://gemini.google.com/app").map((ability) => ability.name);
  assert.deepEqual(gemini.sort(), ["ask", "ask_about_video", "edit_image", "make_image"]);
  assert.deepEqual(
    builtinAbilities("twitter.com")
      .map((ability) => ability.name)
      .sort(),
    ["research", "thread"],
  );
  assert.ok(builtinSites().includes("perplexity.ai"));
  assert.deepEqual(builtinAbilities("shop.example"), []);
  for (const ability of builtinAbilities("x.com")) assert.equal(ability.createdBy, "builtin");
});

test("every built-in's code parses, with the inputs as data", async () => {
  const cases = [
    ["chatgpt.com", "ask", { prompt: 'say "hi"\n`${x}`', effort: "pro", withPage: true }],
    ["gemini.google.com", "ask", { prompt: "hi", files: ["a.pdf"], model: "gemini-2.5-pro" }],
    ["perplexity.ai", "ask", { prompt: "hi", mode: "research" }],
    ["grok.com", "ask", { prompt: "hi", deepSearch: true, withPage: 12 }],
    ["kimi.com", "ask", { prompt: "hi", mode: "researcher" }],
    ["gemini.google.com", "make_image", { prompt: "a fox", aspectRatio: "16:9" }],
    ["gemini.google.com", "edit_image", { prompt: "make it blue", images: ["media/a.png"] }],
    ["gemini.google.com", "ask_about_video", { url: "https://youtu.be/dQw4w9WgXcQ" }],
    ["x.com", "thread", { url: "https://twitter.com/user/status/123" }],
    ["x.com", "research", { topic: "new phones", budget: 5, since: "2026-10-01" }],
  ];
  for (const [site, name, inputs] of cases) {
    const plan = await abilityPlan(site, name, inputs);
    assert.equal(plan.local, true, `${site} ${name} runs in the cell`);
    assert.equal(plan.opensOwnTab, true);
    assert.doesNotThrow(() => parses(plan.code), `${site} ${name} parses`);
  }
  const ask = await abilityPlan("chatgpt.com", "ask", { prompt: 'say "hi"', effort: "pro" });
  assert.match(ask.code, /model=gpt-5-pro/);
  assert.match(ask.code, /let askPrompt = "say \\"hi\\""/);
});

test("bad inputs fail before any tab opens", async () => {
  await assert.rejects(abilityPlan("chatgpt.com", "ask", {}), /INVALID_INPUT/);
  await assert.rejects(abilityPlan("gemini.google.com", "edit_image", { prompt: "x" }), /images/);
  await assert.rejects(abilityPlan("x.com", "thread", { url: "https://x.com/home" }), /post link/);
});

test("a stored ability of the same name replaces the built-in one", async () => {
  const now = new Date().toISOString();
  await saveAbility({
    name: "ask",
    site: "grok.com",
    kind: "read",
    description: "my own",
    inputs: { prompt: { type: "string" } },
    ways: [{ kind: "script", runtime: "node", code: "return { text: inputs.prompt };" }],
    options: {},
    stats: { runs: 0, failures: 0 },
    createdBy: "user",
    createdAt: now,
    updatedAt: now,
  });
  const listed = (await listAbilities("grok.com")).filter((ability) => ability.name === "ask");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].description, "my own");
  assert.equal((await abilityPlan("grok.com", "ask", { prompt: "x" })).local, false);
  await rm(home, { recursive: true, force: true });
});

test("site clients and site pages are built-in abilities in the same registry", async () => {
  const { PLAYBOOKS } = await import("../dist/index.js");
  assert.equal(PLAYBOOKS.length, 17);
  assert.deepEqual(
    builtinAbilities("docs.google.com")
      .map((a) => a.name)
      .sort(),
    ["apply_diffs", "open", "read_doc", "read_sheet"],
  );
  assert.equal(
    builtinAbilities("docs.google.com").find((a) => a.name === "apply_diffs").kind,
    "write",
  );
  assert.deepEqual(
    builtinAbilities("mail.google.com")
      .map((a) => a.name)
      .sort(),
    ["open", "unread"],
  );
  assert.deepEqual(
    builtinAbilities("www.notion.so")
      .map((a) => a.name)
      .sort(),
    ["open", "read_page", "search"],
  );
  const jira = builtinAbilities("acme.atlassian.net");
  assert.deepEqual(
    jira.map((a) => a.name),
    ["open"],
  );
  assert.equal(jira[0].site, "acme.atlassian.net");
  const cases = [
    ["mail.google.com", "unread", { label: "work" }],
    [
      "docs.google.com",
      "read_doc",
      { doc: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit" },
    ],
    [
      "docs.google.com",
      "apply_diffs",
      { doc: "1AbCdEfGhIjKlMnOp", diffs: [{ find: 'a "b"', replace: "`c`" }] },
    ],
    ["docs.google.com", "read_sheet", { sheet: "1AbCdEfGhIjKlMnOp", tab: "Q4", range: "A1:B9" }],
    ["accounts.google.com", "accounts", {}],
    ["contacts.google.com", "search", { query: "ana" }],
    ["youtube.com", "captions", { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", lang: "en" }],
    ["slack.com", "api", { method: "search.messages", params: { query: "x" } }],
    ["notion.so", "search", { query: "plan" }],
    [
      "notion.so",
      "read_page",
      { page: "https://www.notion.so/My-Page-0123456789abcdef0123456789abcdef" },
    ],
    ["linkedin.com", "profile", { profile: "https://www.linkedin.com/in/someone/" }],
    ["github.com", "open", { to: "pull_files", params: { owner: "a", repo: "b", number: 7 } }],
    ["acme.atlassian.net", "open", { to: "jira_issue", params: { key: "AB-1" } }],
  ];
  for (const [site, name, inputs] of cases) {
    const plan = await abilityPlan(site, name, inputs);
    assert.equal(plan.local, true, `${site} ${name} runs in the cell`);
    assert.doesNotThrow(() => parses(plan.code), `${site} ${name} parses`);
  }
  assert.match(
    (
      await abilityPlan("github.com", "open", {
        to: "pull_files",
        params: { owner: "a", repo: "b", number: 7 },
      })
    ).code,
    /github\.com\/a\/b\/pull\/7\/files/,
  );
  assert.match(
    (await abilityPlan("acme.atlassian.net", "open", { to: "jira_issue", params: { key: "AB-1" } }))
      .code,
    /https:\/\/acme\.atlassian\.net\/browse\/AB-1/,
  );
  await assert.rejects(
    abilityPlan("slack.com", "api", { method: "chat.postMessage" }),
    /read methods/,
  );
  await assert.rejects(
    abilityPlan("github.com", "open", { to: "repo", params: {} }),
    /owner, repo/,
  );
});

test("site pages fill their addresses, and ids come from links", async () => {
  const { playbookBrief, playbookUrl, googleFileId, notionPageId, youtubeId } =
    await import("../dist/index.js");
  assert.equal(
    playbookUrl("https://mail.google.com/mail/u/{account}/?view=cm&fs=1&to={to}&su={subject}", "", {
      to: "a@b.c",
    }),
    "https://mail.google.com/mail/u/0/?view=cm&fs=1&to=a%40b.c",
  );
  assert.match(playbookBrief("github.com"), /pages \(site\.run\("open"/);
  assert.match(playbookBrief("github.com"), /shortcuts: \/ search/);
  assert.equal(playbookBrief("shop.example"), "");
  assert.equal(
    googleFileId("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=0"),
    "1AbCdEfGhIjKlMnOp",
  );
  assert.equal(youtubeId("https://youtu.be/dQw4w9WgXcQ?t=3"), "dQw4w9WgXcQ");
  assert.equal(
    notionPageId("0123456789abcdef0123456789abcdef"),
    "01234567-89ab-cdef-0123-456789abcdef",
  );
});
