// End to end: the built extension in real Chrome, the bridge, the CLI and the MCP server.
// The bridge suites are split by theme so CI shards run them side by side: this file covers the
// native host handshake, CLI cells, tabs, groups and the feedback surfaces.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bridgeSuite, cli, run, sleep, nativeBootstrap } from "./helpers/bridge-suite.mjs";
import { uiScript } from "../packages/site-mapper/dist/providers.js";

bridgeSuite(
  "agents drive real Chrome through the bridge, the CLI and MCP",
  async (t, { env, home, siteUrl, worker, state }) => {
    await t.test("the native host answers the extension with the bridge endpoint", async () => {
      const reply = await nativeBootstrap(env);
      assert.equal(reply.ok, true);
      assert.equal(reply.endpoint, `ws://127.0.0.1:${state.port}/graft/v1`);
      assert.equal(reply.connectionGrant, state.token);
    });

    await t.test("the CLI runs a cell that opens a tab and acts on it", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          `page = await browser.openTab(${JSON.stringify(siteUrl)}); const s = await bu.state(); await bu.click(/\\[(\\d+)\\] button "Buy"/.exec(s)[1]); await page.evaluate(() => document.title)`,
        ],
        { env },
      );
      assert.match(stdout, /button "Buy"/);
      assert.match(stdout, /→ bought/);
    });

    await t.test("the CLI session keeps its variables and tabs between calls", async () => {
      const { stdout } = await run(process.execPath, [cli, "repl", "page.url"], { env });
      assert.match(stdout, new RegExp("→ " + siteUrl.replaceAll(".", "\\.")));
    });

    await t.test("a timed-out cell does not keep running into the next cell", async () => {
      const timed = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "deadline",
          "--timeout",
          "1000",
          `page = await browser.openTab(${JSON.stringify(siteUrl)});
            kept = 42;
            await new Promise((done) => setTimeout(done, 8000));
            kept`,
        ],
        { env },
      ).catch((error) => error);
      const output = String(timed.stdout ?? "") + String(timed.stderr ?? "");
      assert.match(output, /deadline/i, output);
      assert.match(output, /realm was reset/, output);
      const after = await run(
        process.execPath,
        [cli, "repl", "--session", "deadline", "typeof kept"],
        { env },
      );
      assert.match(after.stdout, /undefined/, after.stdout);
    });

    await t.test("openTab makes the new tab current and bu.use takes a tab id", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          `const first = page.target.tabId; await browser.openTab(${JSON.stringify(siteUrl + "api/items")}, {newTab: true}); const opened = page.url; await bu.use(first); [opened.endsWith("/api/items"), page.target.tabId === first]`,
        ],
        { env },
      );
      assert.match(stdout, /→ \[\s*true,\s*true\s*\]/);
    });

    await t.test(
      "common Playwright habits work: getTab, page.playwright, load states, wheel scrolls",
      async () => {
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            `const tab = await browser.getTab(page.target.tabId); await tab.playwright.waitForLoadState('domcontentloaded'); await tab.waitForLoadState('load', { timeout: 20000 }); await tab.scroll({ deltaY: 300 }); await tab.scroll({ direction: 'up', amount: 300 }); await tab.title()`,
          ],
          { env },
        );
        assert.match(stdout, /→ "Shop"|→ Shop|bought/);
      },
    );

    await t.test(
      "agent tabs are grouped, rules work, history and bookmarks ask for their permission",
      async () => {
        const cell = (code) =>
          run(process.execPath, [cli, "repl", "--session", "tools", code], { env });
        const opened = await cell(
          `page = await browser.openTab(${JSON.stringify(siteUrl)}); page.target.tabId`,
        );
        assert.match(opened.stdout, /→ \d+/, opened.stdout + opened.stderr);
        const tabId = Number(/→ (\d+)/.exec(opened.stdout)[1]);
        const grouped = await worker("Runtime.evaluate", {
          expression: `chrome.tabs.get(${tabId}).then(async (t) => t.groupId === -1 ? null : (await chrome.tabGroups.get(t.groupId)).title)`,
          awaitPromise: true,
          returnByValue: true,
        });
        // The shared group carries the host name and how many chats have tabs in it ("Agent · 3").
        assert.equal(
          String(grouped.result.result.value)
            .replace(/\u2063.*$/, "")
            .replace(/\s*·\s*\d+$/, ""),
          "Agent",
        );

        const { stdout } = await cell(`
          await page.rules.block({ urls: ["/api/items"] });
          await page.rules.mock("/api/mocked", { mocked: true });
          await page.rules.headers({ "Accept-Language": "hi-IN" });
          const blocked = await page.evaluate(() => fetch("/api/items").then(() => "loaded", () => "blocked"));
          const mocked = await page.evaluate(() => fetch("/api/mocked").then((r) => r.json()));
          const language = (await page.fetchJson("/api/language")).language;
          const rules = (await page.rules.list()).length;
          await page.rules.clear();
          const after = await page.evaluate(() => fetch("/api/items").then(() => "loaded", () => "blocked"));
          const refused = (call) => call.then(() => "granted", (error) => String(error.message));
          const history = await refused(browser.history.search("Shop", { days: 1 }));
          const bookmark = await refused(browser.bookmarks.create({ title: "bue-test", url: ${JSON.stringify(siteUrl)} }));
          console.log("RESULT " + JSON.stringify({ blocked, mocked, language, rules, after, history, bookmark }))`);
        assert.match(stdout, /RESULT /, stdout);
        const { history, bookmark, ...rules } = JSON.parse(/RESULT (.*)/.exec(stdout)[1]);
        assert.deepEqual(rules, {
          blocked: "blocked",
          mocked: { mocked: true },
          language: "hi-IN",
          rules: 3,
          after: "loaded",
        });
        // history and bookmarks are optional permissions: until the user grants them in
        // chrome://extensions, the agent is told which one to allow.
        assert.match(history, /PERMISSION_NEEDED: allow "history"/, stdout);
        assert.match(bookmark, /PERMISSION_NEEDED: allow "bookmarks"/, stdout);
      },
    );

    await t.test("only the agent's own tabs join its group", async () => {
      const cell = (code) =>
        run(process.execPath, [cli, "repl", "--session", "tab-groups", code], { env });
      const opened = await cell(
        `page = await browser.openTab(${JSON.stringify(siteUrl + "?grouped")}, { newTab: true }); console.log("AGENT " + page.target.tabId)`,
      );
      const agentId = Number(/AGENT (\d+)/.exec(opened.stdout)[1]);
      const info = async (id) =>
        (
          await worker("Runtime.evaluate", {
            expression: `chrome.tabs.get(${id}).then((t) => ({ groupId: t.groupId, windowId: t.windowId }))`,
            awaitPromise: true,
            returnByValue: true,
          })
        ).result.result.value;
      const agent = await info(agentId);
      assert.ok(agent.groupId >= 0, opened.stdout);

      // A tab Chrome creates for a link or window.open: it inherits the opener's group on its
      // own, and the guard has to take it back out.
      const linked = (
        await worker("Runtime.evaluate", {
          expression: `chrome.tabs.create({ windowId: ${agent.windowId}, openerTabId: ${agentId}, url: ${JSON.stringify(siteUrl + "?linked")}, active: false }).then((t) => t.id)`,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result.result.value;
      await new Promise((done) => setTimeout(done, 600));
      assert.equal((await info(linked)).groupId, -1, "a link tab stays out of the group");

      // A real target=_blank click and window.open from the agent's page.
      const popups = await cell(`
          const before = new Set((await browser.tabs()).map((tab) => tab.id));
          await page.evaluate(() => {
            const a = document.createElement("a");
            a.id = "blank-link"; a.href = "/next"; a.target = "_blank"; a.textContent = "next";
            const b = document.createElement("button");
            b.id = "win-button"; b.textContent = "win";
            b.onclick = () => window.open("/next2", "_blank");
            document.body.append(a, b);
          });
          // A real click carries user activation, so Chrome opens the tab.
          await page.locator("#blank-link").click();
          await new Promise((done) => setTimeout(done, 900));
          await page.locator("#win-button").click();
          await new Promise((done) => setTimeout(done, 900));
          const fresh = (await browser.tabs()).filter((tab) => !before.has(tab.id));
          console.log("NEW " + JSON.stringify({
            tabs: fresh.map((tab) => ({ id: tab.id, groupId: tab.groupId, url: tab.url })),
          }));`);
      const fresh = JSON.parse(/NEW (.*)/.exec(popups.stdout)[1]);
      assert.ok(fresh.tabs.length >= 2, popups.stdout);
      for (const tab of fresh.tabs) assert.equal(tab.groupId, -1, popups.stdout);

      // A plain new tab in the same window (Ctrl+T) is not the agent's.
      const plain = (
        await worker("Runtime.evaluate", {
          expression: `chrome.tabs.create({ windowId: ${agent.windowId}, active: false }).then((t) => t.id)`,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result.result.value;
      await new Promise((done) => setTimeout(done, 300));
      assert.equal((await info(plain)).groupId, -1);

      // The user's own group is left alone.
      const user = (
        await worker("Runtime.evaluate", {
          expression: `(async () => {
              const windowId = ${agent.windowId};
              const a = await chrome.tabs.create({ windowId, url: ${JSON.stringify(siteUrl + "?user-a")}, active: false });
              const b = await chrome.tabs.create({ windowId, url: ${JSON.stringify(siteUrl + "?user-b")}, active: false });
              const groupId = await chrome.tabs.group({ tabIds: [a.id, b.id], createProperties: { windowId } });
              await chrome.tabGroups.update(groupId, { title: "User picks" });
              return { groupId, tabs: [a.id, b.id] };
            })()`,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result.result.value;
      await cell(`await page.getByRole("button", { name: "Buy" }).click(); null`);
      await new Promise((done) => setTimeout(done, 400));
      for (const id of user.tabs) assert.equal((await info(id)).groupId, user.groupId);

      // The setting turns grouping off for tabs opened afterwards.
      const off = await cell(`
          const before = await browser.tabGrouping();
          await browser.tabGrouping(false);
          const tab = await browser.openTab(${JSON.stringify(siteUrl + "?ungrouped")}, { newTab: true });
          const grouped = (await browser.tabs()).find((item) => item.id === tab.target.tabId)?.groupId;
          await browser.tabGrouping(true);
          console.log("OFF " + JSON.stringify({ before, grouped }));`);
      const setting = JSON.parse(/OFF (.*)/.exec(off.stdout)[1]);
      assert.equal(setting.before, true, off.stdout);
      assert.equal(setting.grouped, -1, off.stdout);

      await worker("Runtime.evaluate", {
        expression: `chrome.tabs.remove([${user.tabs.join(",")}, ${linked}, ${plain}])`,
        awaitPromise: true,
      });
    });

    await t.test("the agent feedback conveniences answer in one cell", async () => {
      const cell = (code) =>
        run(process.execPath, [cli, "repl", "--session", "feedback", code], { env });
      const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(siteUrl + "?feedback")});
          const mine = await browser.myTabs();
          const filtered = await browser.tabs({ mine: true });
          const failure = await page.navigate("http://127.0.0.1:1/nope").then(() => null, (error) => String(error.message || error));
          const lastError = page.lastError;
          const forbidden = await browser.fetch(${JSON.stringify(siteUrl + "api/forbidden")}).then((result) => ({ status: result.status, hint: result.hint }), (error) => ({ error: String(error.message || error) }));
          console.log("FEEDBACK " + JSON.stringify({
            mine: mine.map((tab) => tab.id),
            filtered: filtered.map((tab) => tab.id),
            failure,
            lastError,
            forbidden,
          }));`);
      const value = JSON.parse(/FEEDBACK (.*)/.exec(stdout)[1]);
      assert.ok(value.mine.length >= 1, stdout);
      assert.deepEqual(value.filtered, value.mine, stdout);
      assert.ok(value.failure, stdout);
      assert.equal(value.lastError.url, "http://127.0.0.1:1/nope", stdout);
      assert.ok(value.lastError.code, stdout);
      assert.equal(value.lastError.stage, "navigate", stdout);
      assert.equal(value.forbidden.status, 403, stdout);
      assert.match(String(value.forbidden.hint), /referer|origin/i, stdout);

      // A cell from a file, and --quiet keeps stdout empty.
      const file = join(home, "cell.js");
      await writeFile(file, "6 * 7");
      const quiet = await run(
        process.execPath,
        [cli, "repl", "@" + file, "--session", "feedback-file", "--quiet"],
        { env },
      );
      assert.equal(quiet.stdout.trim(), "");
      const loud = await run(
        process.execPath,
        [cli, "repl", "@" + file, "--session", "feedback-file"],
        { env },
      );
      assert.match(loud.stdout, /42/);

      const summary = await run(process.execPath, [cli, "commands", "--summary"], { env });
      assert.match(summary.stdout, /ask: /);

      // Providers are listed without touching a provider, and a bad name says so.
      const listed = JSON.parse(
        (await run(process.execPath, [cli, "providers", "--json"], { env })).stdout,
      );
      assert.equal(listed.providers.length, 5, JSON.stringify(listed));
      const unknown = await run(process.execPath, [cli, "ask", "nope", "hello", "--json"], {
        env,
      }).then(
        () => "",
        (error) =>
          String(error.stdout ?? "") + String(error.stderr ?? "") + String(error.message ?? ""),
      );
      assert.match(unknown, /PROVIDER_UNKNOWN/);
    });

    await t.test(
      "the browser surfaces answer DNS, media, functions and workspace reads",
      async () => {
        const cell = (code) =>
          run(process.execPath, [cli, "repl", "--session", "surfaces", code], { env });
        const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(siteUrl + "hls")});
          await page.waitForTimeout(1200);
          const manifest = await page.media.manifest();
          const funcs = await page.functions();
          const dns = await page.dns();
          await page.setExtraHTTPHeaders({ "accept-language": "fr-FR" });
          const language = await page.evaluate(() => fetch("/api/language").then((reply) => reply.json()));
          const origin = await browser.fetch(${JSON.stringify(siteUrl + "api/origin")}, { asOrigin: true }).then((reply) => reply.json);
          const echo = await browser.fetch(${JSON.stringify(siteUrl + "api/echo")}, { method: "POST", json: { hello: "world" } }).then((reply) => reply.json);
          const exported = await page.network.export({ match: "stream.m3u8" });
          await artifact("hello.txt", "from the workspace");
          const read = await browser.workspace.read("hello.txt");
          const listed = await browser.workspace.list("");
          const slow = await page.navigate(${JSON.stringify(siteUrl + "slow")}, { timeoutMs: 900 }).catch((error) => ({ error: String(error && error.message || error) }));
          console.log("SURFACES " + JSON.stringify({
            manifest,
            funcs: funcs.filter((fn) => fn.name === "publicFunction"),
            dns,
            language,
            origin,
            echo,
            exported: exported.requests.map((item) => ({ method: item.method, url: item.url })),
            read,
            listed: listed.map((entry) => entry.name),
            slow,
          }));`);
        const value = JSON.parse(/SURFACES (.*)/.exec(stdout)[1]);
        assert.equal(value.manifest.kind, "hls", stdout);
        assert.match(value.manifest.url, /stream\.m3u8/, stdout);
        assert.deepEqual(value.funcs, [{ name: "publicFunction", arity: 2 }], stdout);
        assert.equal(value.dns.address, "127.0.0.1", stdout);
        assert.equal(value.language.language, "fr-FR", stdout);
        assert.match(String(value.origin.referer), /127\.0\.0\.1/, stdout);
        assert.equal(value.echo.body, JSON.stringify({ hello: "world" }), stdout);
        assert.ok(
          value.exported.some((item) => item.url.includes("stream.m3u8")),
          stdout,
        );
        assert.equal(value.read, "from the workspace", stdout);
        assert.ok(value.listed.includes("hello.txt"), stdout);
        assert.ok(
          value.slow?.timedOut === true ||
            value.slow?.data?.timedOut === true ||
            /TIMEOUT:.*still shows/.test(value.slow?.error ?? ""),
          stdout,
        );

        const kept = await cell(
          `page = await browser.keepPage(${JSON.stringify(siteUrl + "?kept-warm")}); page.target.tabId`,
        );
        const keptId = Number(/(?:^|\n)\s*(?:→\s*)?(\d+)\s*(?:\n|$)/.exec(kept.stdout)?.[1]);
        assert.ok(Number.isInteger(keptId), kept.stdout);
        const again = await cell(
          `page = await browser.keepPage(${JSON.stringify(siteUrl + "?kept-warm")}); page.target.tabId`,
        );
        assert.match(again.stdout, new RegExp(`\\b${keptId}\\b`), again.stdout);
      },
    );

    await t.test("the provider page fallback types a prompt and reads the answer", async () => {
      const script = uiScript("gemini", "hello there", { timeoutMs: 15000, pollMs: 200 });
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "provider-ui",
          `page = await browser.openTab(${JSON.stringify(siteUrl + "provider")}, { foreground: true }); await page.waitForTimeout(300); ${script}`,
        ],
        { env },
      );
      assert.match(stdout, /answer: hello there/, stdout);
    });

    await t.test(
      "browser results count the tabs a run owns, and reset keeps only kept tabs",
      async () => {
        const cell = (code) =>
          run(process.execPath, [cli, "repl", "--session", "tabs-reset", code], { env });
        const opened = await cell(
          `page = await browser.openTab(${JSON.stringify(siteUrl + "?tab-line")}); page.target.tabId`,
        );
        assert.match(
          opened.stdout,
          /tabs: opened \d+, closed \d+, mine \d+ \(\d+\), total \d+/,
          opened.stdout,
        );
        const reset = await cell(`
          const kept = await browser.openTab(${JSON.stringify(siteUrl + "?kept")}, { newTab: true });
          await kept.keep();
          await browser.openTab(${JSON.stringify(siteUrl + "?discard")}, { newTab: true });
          const result = await browser.reset();
          ({ result, urls: (await browser.tabs()).map((tab) => tab.url) });`);
        const parsed = JSON.parse(
          reset.stdout
            .slice(reset.stdout.indexOf("→ ") + 2, reset.stdout.lastIndexOf("\ntabs:"))
            .trim(),
        );
        const value = parsed.result;
        assert.ok(value.closed.length >= 1, reset.stdout);
        const urls = parsed.urls;
        assert.ok(
          urls.some((url) => url.endsWith("?kept")),
          reset.stdout,
        );
        assert.ok(!urls.some((url) => url.endsWith("?discard")), reset.stdout);
      },
    );

    await t.test("closeTab closes its own tabs and only detaches from the user's", async () => {
      const created = await worker("Runtime.evaluate", {
        expression: `chrome.tabs.create({ url: ${JSON.stringify(siteUrl + "?user-tab")}, active: false }).then((tab) => tab.id)`,
        awaitPromise: true,
        returnByValue: true,
      });
      const userTabId = created.result.result.value;
      const cell = (code) =>
        run(process.execPath, [cli, "repl", "--session", "close-tabs", code], { env });
      const closed = await cell(`
          const mine = await browser.openTab(${JSON.stringify(siteUrl + "?mine")}, { newTab: true });
          const mineId = mine.target.tabId;
          const listed = await browser.tabs();
          const mineIds = listed.filter((tab) => tab.mine).map((tab) => tab.id);
          const userMine = listed.find((tab) => tab.id === ${userTabId})?.mine;
          const result = await browser.closeTab(mineId);
          const gone = await (async () => {
            for (let i = 0; i < 50; i++) {
              if (!(await browser.tabs()).some((tab) => tab.id === mineId)) return true;
              await new Promise((done) => setTimeout(done, 50));
            }
            return false;
          })();
          const userResult = await browser.closeTab(${userTabId}).then((value) => value, (error) => String(error.message || error));
          const userStill = (await browser.tabs()).some((tab) => tab.id === ${userTabId});
          console.log("CLOSE " + JSON.stringify({ mineId, mineIds, userMine, result, gone, userResult, userStill }));`);
      assert.match(closed.stdout, /CLOSE /, closed.stdout);
      const value = JSON.parse(/CLOSE (.*)/.exec(closed.stdout)[1]);
      assert.ok(value.mineIds.length >= 1, closed.stdout);
      assert.equal(value.userMine, false, closed.stdout);
      assert.deepEqual(value.result, { closed: value.mineId }, closed.stdout);
      assert.equal(value.gone, true, closed.stdout);
      // A tab the user already had is borrowed: closeTab detaches from it and never closes it.
      assert.deepEqual(value.userResult.closed, 0, closed.stdout);
      assert.equal(value.userResult.detached, true, closed.stdout);
      assert.match(value.userResult.note, /borrowed/, closed.stdout);
      assert.equal(value.userStill, true, closed.stdout);

      const splitSupport = await worker("Runtime.evaluate", {
        expression: "typeof chrome.tabs.createSplit",
        returnByValue: true,
      });
      if (splitSupport.result.result.value === "function") {
        const opened = await cell(`
            const first = await browser.openTab(${JSON.stringify(siteUrl + "?split-a")}, { newTab: true });
            const second = await browser.openTab(${JSON.stringify(siteUrl + "?split-b")}, { newTab: true });
            console.log("SPLIT " + JSON.stringify({ first: first.target.tabId, second: second.target.tabId }));`);
        const splitIds = JSON.parse(/SPLIT (.*)/.exec(opened.stdout)[1]);
        const split = await worker("Runtime.evaluate", {
          expression: `chrome.tabs.createSplit([${splitIds.first}, ${splitIds.second}]).then((id) => id)`,
          awaitPromise: true,
          returnByValue: true,
        });
        assert.equal(typeof split.result.result.value, "number", JSON.stringify(split));
        const after = await cell(`
            const result = await browser.closeTab(${splitIds.first});
            const firstGone = await (async () => {
              for (let i = 0; i < 50; i++) {
                if (!(await browser.tabs()).some((tab) => tab.id === ${splitIds.first})) return true;
                await new Promise((done) => setTimeout(done, 50));
              }
              return false;
            })();
            const tabs = await browser.tabs();
            console.log("SPLITCLOSE " + JSON.stringify({
              result,
              firstGone,
              secondThere: tabs.some((tab) => tab.id === ${splitIds.second}),
            }));`);
        const splitClosed = JSON.parse(/SPLITCLOSE (.*)/.exec(after.stdout)[1]);
        assert.deepEqual(splitClosed.result, { closed: splitIds.first }, after.stdout);
        assert.equal(splitClosed.firstGone, true, after.stdout);
        assert.equal(splitClosed.secondThere, true, after.stdout);
        const pair = await worker("Runtime.evaluate", {
          expression: `chrome.tabs.get(${splitIds.second}).then((tab) => tab.splitViewId)`,
          awaitPromise: true,
          returnByValue: true,
        });
        assert.equal(pair.result.result.value, -1, JSON.stringify(pair));
        await cell(`await browser.closeTab(${splitIds.second});`);
      }
      await worker("Runtime.evaluate", {
        expression: `chrome.tabs.remove(${userTabId})`,
        awaitPromise: true,
      });
    });

    await t.test(
      "popups park without joining the agent group, and a quiet tab blocks them",
      async () => {
        const cell = (code) =>
          run(process.execPath, [cli, "repl", "--session", "popups", code], { env });
        const parked = await cell(`
          page = await browser.openTab(${JSON.stringify(siteUrl + "popunder")}, { newTab: true });
          await page.getByRole("button", { name: "open" }).click();
          await new Promise((done) => setTimeout(done, 1200));
          const popups = (await page.popups()).data.tabs;
          const tabs = await browser.tabs();
          console.log("POPUPS " + JSON.stringify({
            popups: popups.map((tab) => ({ id: tab.target.tabId, url: tab.url, groupId: tab.groupId, active: tab.active })),
            active: tabs.filter((tab) => tab.active).map((tab) => tab.url),
          }));`);
        const seen = JSON.parse(/POPUPS (.*)/.exec(parked.stdout)[1]);
        assert.equal(seen.popups.length, 1, parked.stdout);
        assert.match(seen.popups[0].url, /popup/, parked.stdout);
        assert.equal(seen.popups[0].active, false, parked.stdout);
        assert.equal(seen.popups[0].groupId, -1, parked.stdout);

        const quiet = await cell(`
          page = await browser.openTab(${JSON.stringify(siteUrl + "popunder")}, { newTab: true, quiet: true });
          await page.getByRole("button", { name: "open" }).click();
          await new Promise((done) => setTimeout(done, 800));
          const popups = (await page.popups()).data.tabs;
          const media = await page.evaluate(() => Array.from(document.querySelectorAll("video,audio")).map((item) => ({
            paused: item.paused, muted: item.muted, autoplay: item.autoplay,
          })));
          console.log("QUIET " + JSON.stringify({ popups: popups.length, media }));`);
        const quietSeen = JSON.parse(/QUIET (.*)/.exec(quiet.stdout)[1]);
        assert.equal(quietSeen.popups, 0, quiet.stdout);
      },
    );

    await t.test("a quiet autoplay page is paused and muted", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "quiet-media",
          `page = await browser.openTab(${JSON.stringify(siteUrl + "autoplay")}, { newTab: true, quiet: true });
            await new Promise((done) => setTimeout(done, 500));
            console.log("MEDIA " + JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll("video,audio")).map((item) => ({ paused: item.paused, muted: item.muted, autoplay: item.autoplay })))));`,
        ],
        { env },
      );
      const media = JSON.parse(/MEDIA (.*)/.exec(stdout)[1]);
      assert.deepEqual(
        media.map((item) => [item.paused, item.muted, item.autoplay]),
        [
          [true, true, false],
          [true, true, false],
        ],
        stdout,
      );
    });

    await t.test("browser.job outlives the cell and reports per-item results", async () => {
      const cell = (code) =>
        run(process.execPath, [cli, "repl", "--session", "jobs", code], { env });
      const started = await cell(`
          job = await browser.job([
            ${JSON.stringify(siteUrl + "job?i=1")},
            ${JSON.stringify(siteUrl + "job?i=2")}
          ], async (tab, item) => ({ item, title: await tab.title() }), { concurrency: 1, timeoutMs: 15000 });
          console.log("JOB " + JSON.stringify(job));`);
      const job = JSON.parse(/JOB (.*)/.exec(started.stdout)[1]);
      assert.equal(job.status, "running", started.stdout);
      let seen;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const result = await cell(`
            const state = await browser.job.status(job.jobId);
            const done = await browser.job.result(job.jobId);
            console.log("JOBRESULT " + JSON.stringify({ state, done }));`);
        seen = JSON.parse(/JOBRESULT (.*)/.exec(result.stdout)[1]);
        if (seen.state.status === "complete") break;
        await sleep(500);
      }
      assert.equal(seen.state.status, "complete", JSON.stringify(seen));
      assert.equal(seen.done.results.length, 2, JSON.stringify(seen));
      assert.deepEqual(
        seen.done.results.map((item) => item.value.title),
        ["Job 1", "Job 2"],
        JSON.stringify(seen),
      );
    });

    await t.test("a tab the user closed is reopened fresh with a warning", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "closed-tab",
          `page = await browser.openTab(${JSON.stringify(siteUrl + "?closed")}, { newTab: true });
            const first = page.target.tabId;
            await __call({ tabs: "close", tabId: first }); // as the user would: not through the agent's own close
            const fresh = await browser.openTab(${JSON.stringify(siteUrl + "?closed")}).then((tab) => tab.target.tabId, (error) => "error: " + error.message);
            const live = (await browser.tabs()).some((tab) => tab.id === fresh);
            console.log("CLOSED " + JSON.stringify({ first, fresh, live }));`,
        ],
        { env },
      );
      const value = JSON.parse(/CLOSED (.*)/.exec(stdout)[1]);
      assert.equal(typeof value.fresh, "number", stdout);
      assert.notEqual(value.fresh, value.first, stdout);
      assert.equal(value.live, true, stdout);
      assert.match(stdout, /opened a fresh tab/, stdout);
    });
  },
);
