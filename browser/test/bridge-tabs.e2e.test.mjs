// End to end split of the bridge suite: tab handling, quiet pages, jobs, popups, recording and
// the Playwright-style page surfaces. Shares the harness in ./helpers/bridge-suite.mjs.
import assert from "node:assert/strict";
import { bridgeSuite, cli, run } from "./helpers/bridge-suite.mjs";

bridgeSuite(
  "agents drive real Chrome: tabs, quiet pages and page surfaces",
  async (t, { env, home, siteUrl, worker }) => {
    await t.test("activeTab returns a live active tab", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "active-window",
          `const first = await browser.openTab(${JSON.stringify(siteUrl + "?window-one")}, { newTab: true, foreground: true });
            const active = await browser.activeTab();
            const tabs = await browser.tabs();
            console.log("ACTIVE " + JSON.stringify({
              active: active.target.tabId,
              live: tabs.some((tab) => tab.target.tabId === active.target.tabId && tab.active),
              first: first.target.tabId,
            }));`,
        ],
        { env },
      );
      const seen = JSON.parse(/ACTIVE (.*)/.exec(stdout)[1]);
      assert.equal(seen.live, true, stdout);
    });

    await t.test("tabs are reused, permissions preset, and the cursor shows", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "reuse",
          `const a = await browser.openTab(${JSON.stringify(siteUrl)});
            const b = await browser.openTab(${JSON.stringify(siteUrl)});
            const flat = (await browser.tabs()).every((tab) => typeof tab.tabId === "number");
            await page.setLocation(28.61, 77.21);
            const latitude = await page.evaluate(() => new Promise((done) =>
              navigator.geolocation.getCurrentPosition((p) => done(p.coords.latitude), (e) => done("error " + e.code))));
            await page.getByRole("button", { name: "Buy" }).click();
            const cursor = await page.evaluate(() => [...document.documentElement.children].some((n) => n.style.zIndex === "2147483647" && n.style.contain === "strict"));
            console.log("RESULT " + JSON.stringify({ reused: a.target.tabId === b.target.tabId, flat, latitude, cursor }))`,
        ],
        { env },
      );
      assert.match(stdout, /RESULT /, stdout);
      assert.deepEqual(JSON.parse(/RESULT (.*)/.exec(stdout)[1]), {
        reused: true,
        flat: true,
        latitude: 28.61,
        cursor: true,
      });
    });

    await t.test(
      "quiet reads, moving tabs, network list without start, large artifacts in pieces",
      async () => {
        await run(
          process.execPath,
          [cli, "repl", "--session", "quiet", `await browser.openTab(${JSON.stringify(siteUrl)})`],
          { env },
        );
        const read = await run(
          process.execPath,
          [cli, "repl", "--session", "quiet", "await page.evaluate(() => document.title)"],
          { env },
        );
        assert.doesNotMatch(read.stdout, /\[ok\] evaluate/, read.stdout);
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "quiet",
            `const first = await browser.openTab(${JSON.stringify(siteUrl + "?a")}, { newTab: true });
            const second = await browser.openTab(${JSON.stringify(siteUrl + "?b")}, { newTab: true });
            const [moved] = await browser.moveTab(second, { index: 0 });
            const listed = await second.network.list();
            const saved = await artifact("big.txt", "x".repeat(2500000) + "é");
            console.log("RESULT " + JSON.stringify({
              movedFirst: moved.index === 0 && moved.tabId === second.target.tabId,
              listed: Array.isArray(listed),
              bytes: saved.bytes,
            }))`,
          ],
          { env },
        );
        assert.match(stdout, /RESULT /, stdout);
        assert.deepEqual(JSON.parse(/RESULT (.*)/.exec(stdout)[1]), {
          movedFirst: true,
          listed: true,
          bytes: 2500002,
        });
        // A tab picked from browser.tabs() is attached by its listed entry.
        const attached = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "quiet",
            `const [listed] = await browser.tabs(${JSON.stringify(siteUrl + "?a")});
            const borrowed = await browser.attachTab(listed);
            const active = await browser.activeTab().catch((error) => error.message);
            console.log("ATTACHED " + JSON.stringify(await borrowed.evaluate(() => location.search)));
            console.log("GUESSES " + JSON.stringify({
              id: listed.id === listed.tabId,
              listedTitle: await listed.evaluate(() => document.title),
              active: typeof active.tabId === "number" || /not a web page/.test(active),
              snapshot: typeof (await borrowed.domSnapshot()) === "string",
            }));
            await borrowed.goto(${JSON.stringify(siteUrl + "collapsed")});
            const hidden = await borrowed.locator("input[name=search]").fill("x").catch((error) => String(error.message));
            console.log("HIDDEN " + JSON.stringify(hidden))`,
          ],
          { env },
        );
        assert.match(attached.stdout, /ATTACHED "\?a"/, attached.stdout + attached.stderr);
        assert.deepEqual(JSON.parse(/GUESSES (.*)/.exec(attached.stdout)[1]), {
          id: true,
          listedTitle: "Shop",
          active: true,
          snapshot: true,
        });
        assert.match(
          attached.stdout,
          /HIDDEN .*TARGET_HIDDEN.*button\.search-toggle/,
          attached.stdout,
        );
      },
    );

    await t.test(
      "recording: own window, timed actions, hover, mouse steps, onCdp, recordTab",
      async () => {
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "record",
            `const p = await browser.openTab(${JSON.stringify(siteUrl)}, { window: { width: 900, height: 700 } });
            const recording = await p.recordTab({ fps: 30, name: "demo" });
            const hovered = await p.getByRole("button", { name: "Buy" }).hover();
            const clicked = await p.getByRole("button", { name: "Buy" }).click();
            const box = await p.getByRole("button", { name: "Buy" }).boundingBox();
            const moves = [];
            const stream = p.onCdp("Runtime.consoleAPICalled", (params) => moves.push(params.type));
            await stream.ready;
            await p.cdp("Runtime.enable", {});
            await p.evaluate(() => { console.log("one"); console.warn("two"); });
            const before = Date.now();
            await p.mouse.move(10, 10);
            await p.mouse.move(300, 200, { steps: 20 });
            const moveMs = Date.now() - before;
            await new Promise((done) => setTimeout(done, 1500));
            await stream.stop();
            const summary = await recording.stop();
            // Reported, never asserted: a shared machine's wall clock is not a correctness fact.
            console.log("MOVE_MS " + moveMs);
            console.log("RESULT " + JSON.stringify({
              hovered: Boolean(hovered.box && hovered.box.width > 0 && hovered.tStart <= hovered.tEnd),
              clicked: Boolean(clicked.box && clicked.tEnd >= clicked.tStart),
              box: box.width > 0 && box.height > 0,
              logs: moves.includes("log") && moves.includes("warning"),
              frames: summary.frames > 0,
              folder: summary.folder,
            }))`,
          ],
          { env },
        );
        assert.match(stdout, /RESULT /, stdout);
        assert.deepEqual(JSON.parse(/RESULT (.*)/.exec(stdout)[1]), {
          hovered: true,
          clicked: true,
          box: true,
          logs: true,
          frames: true,
          folder: "demo",
        });
      },
    );

    await t.test(
      "page.list reads every row of a virtualized list; tabs print compactly; unknown names get a useful hint",
      async () => {
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "lists",
            `page = await browser.openTab(${JSON.stringify(siteUrl + "virtual")});
            await page.evaluate(() => { document.getElementById("scroller").scrollTop = 3000; });
            const all = await page.list();
            const again = await page.list();
            const capped = await page.list(null, {max: 10});
            const open = all.items.filter((item) => /Yet to apply/.test(item.text)).map((item) => item.text);
            const scrolled = await page.evaluate(() => document.getElementById("scroller").scrollTop);
            const [tab] = await browser.tabs(${JSON.stringify(siteUrl + "virtual")});
            console.log("LIST " + JSON.stringify({count: all.count, complete: all.complete, partial: all.partial, againCount: again.count, againComplete: again.complete, cappedPartial: capped.partial, first: all.items[0].text, open, scrolled}));
            console.log("TAB " + JSON.stringify({keys: Object.keys(JSON.parse(JSON.stringify(tab))), hasTarget: Boolean(tab.target && tab.tabId)}));`,
          ],
          { env },
        );
        assert.deepEqual(
          JSON.parse(/LIST (.*)/.exec(stdout)[1]),
          {
            count: 150,
            complete: true,
            partial: false,
            againCount: 150,
            againComplete: true,
            cappedPartial: true,
            first: "Job 0 Applications closed",
            open: ["Job 120 Yet to apply"],
            scrolled: 3000,
          },
          stdout,
        );
        assert.deepEqual(JSON.parse(/TAB (.*)/.exec(stdout)[1]), {
          keys: ["id", "title", "url", "active", "mine", "label", "control"],
          hasTarget: true,
        });
        const missing = await run(
          process.execPath,
          [cli, "repl", "--session", "lists", "text(JSON.stringify(1))"],
          { env },
        ).catch((error) => error);
        const output = String(missing.stdout ?? "") + String(missing.stderr ?? "");
        assert.match(output, /nothing called text exists here/, output);
        assert.doesNotMatch(output, /WebGL/, output);
        // Names that used to collide with DOM window globals (history, name) keep the agent's
        // values in the local realm and persist cleanly into the next cell.
        const shadowed = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "lists",
            "const [history, name] = await Promise.all([Promise.resolve([1, 2, 3]), 'kept']); ({count: history.length, name})",
          ],
          { env },
        );
        assert.match(shadowed.stdout, /"count": ?3/, shadowed.stdout);
        assert.match(shadowed.stdout, /"name": ?"kept"/, shadowed.stdout);
        const persisted = await run(
          process.execPath,
          [cli, "repl", "--session", "lists", "({count: history.length, name})"],
          { env },
        );
        assert.match(persisted.stdout, /"count": ?3/, persisted.stdout);
        assert.match(persisted.stdout, /"name": ?"kept"/, persisted.stdout);
        // A cell that works but goes the long way gets one tip, once per session.
        const tipCode = "await page.evaluate(() => localStorage.length)";
        const tipped = await run(process.execPath, [cli, "repl", "--session", "lists", tipCode], {
          env,
        });
        assert.match(tipped.stdout, /Tip: never read sign-in data/, tipped.stdout);
        const again = await run(process.execPath, [cli, "repl", "--session", "lists", tipCode], {
          env,
        });
        assert.doesNotMatch(again.stdout, /Tip:/, again.stdout);
        // A tab another session is driving: every tab is open to every session, so attaching
        // gives that tab itself (no private copy) and both can read it.
        const shared = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "lists-other",
            `const [held] = await browser.tabs(${JSON.stringify(siteUrl + "virtual")});
            const mine = await browser.attachTab(held);
            console.log("SHARED " + JSON.stringify({same: mine.target.tabId === held.id, url: mine.url()}));`,
          ],
          { env },
        );
        assert.deepEqual(JSON.parse(/SHARED (.*)/.exec(shared.stdout)[1]), {
          same: true,
          url: siteUrl + "virtual",
        });
      },
    );

    await t.test(
      "Playwright-style calls, extraction, one group for parallel tabs, Google parsing",
      async () => {
        const catalog = siteUrl + "catalog";
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "playwright",
            `page = await browser.openTab(${JSON.stringify(catalog)});
            const title = await page.title();
            const url = page.url();
            const count = await page.locator("li").count();
            const second = await page.locator("li").nth(1).innerText();
            const texts = await page.locator("li").allInnerTexts();
            const heading = await page.$eval("h1", (el) => el.textContent);
            const items = await page.$$eval("li", (els) => els.length);
            await page.getByRole("button", { name: "Add" }).click();
            const added = await page.textContent("#out");
            await page.fill("#q", "phones");
            const typed = await page.inputValue("#q");
            const rows = await page.table("table");
            const links = (await page.links()).map((link) => link.text);
            const regexText = await page.getByText(/^Gam/).innerText();
            await page.evaluate(() => { document.getElementById("out").textContent = ""; });
            await page.getByRole("button", { name: /^ad+$/i }).click();
            const regexClick = await page.textContent("#out");
            const viaTab = String((await browser.tab(page.target.tabId)).url);
            await page.evaluate(() => { const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.setAttribute("aria-label", "Enter your origin"); d.style.cssText = "position:fixed;inset:0;background:#fff"; d.innerHTML = '<input aria-label="Where else?">'; document.body.append(d); });
            const blocked = await page.getByRole("button", { name: "Add" }).click().then(() => "clicked", (error) => String(error.message || error));
            await page.evaluate(() => document.querySelector("[role=dialog]").remove());
            await page.evaluate(() => { const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.style.cssText = "position:fixed;inset:0;background:#fff;padding:40px"; d.onclick = (event) => { if (event.target === d) document.title = "dialog-clicked"; }; d.innerHTML = '<label style="display:block"><input id="inner" type="checkbox" style="pointer-events:none"> Option</label><div id="bare" style="pointer-events:none;width:40px;height:20px"><input id="plain" type="checkbox" style="pointer-events:none"></div>'; document.body.append(d); });
            const ancestorHit = await page.locator("#inner").click().then(() => "clicked", (error) => String(error.message || error));
            const innerChecked = await page.evaluate(() => document.querySelector("#inner").checked);
            const plainHit = await page.locator("#plain").click().then(() => "clicked", (error) => String(error.message || error));
            const plainChecked = await page.evaluate(() => document.querySelector("#plain").checked);
            const ancestorTitle = await page.title();
            await page.evaluate(() => document.querySelector("[role=dialog]").remove());
            const filtered = await page.locator("li").filter({ hasText: "Beta" }).first().textContent();
            const orTexts = await page.locator("li").filter({ hasText: "Gamma" }).or(page.locator("li").filter({ hasText: "Alpha" })).allInnerTexts();
            const andCount = await page.locator("li").and(page.locator("li").filter({ hasText: "Beta" })).count();
            await page.wait(50);
            await page.waitForSelector("body", { timeout: 20000 });
            await page.console({ clear: true });
            await page.evaluate(() => console.error("boom from page"));
            const consoleErrors = (await page.console({ errors: true })).map((entry) => entry.text).join(" ");
            await page.dialogs("dismiss");
            const confirmed = await page.evaluate(() => window.confirm("Remove item?"));
            const pdf = await page.pdf("catalog.pdf");
            await page.emulate({ device: "iPhone", colorScheme: "dark" });
            const mobile = await page.evaluate(() => ({ touch: matchMedia("(pointer: coarse)").matches, dark: matchMedia("(prefers-color-scheme: dark)").matches, ua: /iPhone/.test(navigator.userAgent) }));
            await page.emulate({ reset: true });
            const downloads = Array.isArray(await browser.downloads.list());
            const tabs = await Promise.all(["a", "b", "c"].map((q) => browser.openTab(${JSON.stringify(siteUrl)} + "?q=" + q)));
            const sample = '<div data-rpos="0"><a href="/url?q=https://example.com/one"><h3>One result</h3></a><span>First snippet</span></div>' +
              '<div data-rpos="1"><a href="https://www.google.com/x"><h3>Google itself</h3></a></div>';
            const parsed = await __parseGoogle(sample, 5);
            console.log("RESULT " + JSON.stringify({ title, url, count, second, texts, heading, items, added, typed, rows, links, parsed, regexText, regexClick, viaTab, blocked, ancestorHit, innerChecked, plainHit, plainChecked, ancestorTitle, filtered, orTexts, andCount, consoleErrors, confirmed, pdf, mobile, downloads,
              tabIds: tabs.map((tab) => tab.target.tabId) }))`,
          ],
          { env },
        );
        assert.match(stdout, /RESULT /, stdout);
        const result = JSON.parse(/RESULT (.*)/.exec(stdout)[1]);
        assert.equal(result.title, "Catalog");
        assert.equal(result.url, catalog);
        assert.equal(result.count, 3);
        assert.equal(result.second, "Beta");
        assert.deepEqual(result.texts, ["Alpha", "Beta", "Gamma"]);
        assert.equal(result.heading, "Catalog");
        assert.equal(result.items, 3);
        assert.equal(result.added, "added");
        assert.equal(result.regexText, "Gamma");
        assert.equal(result.regexClick, "added");
        assert.equal(result.viaTab, catalog);
        assert.match(result.consoleErrors, /boom from page/);
        assert.equal(result.confirmed, false);
        assert.deepEqual(result.pdf, { saved: "catalog.pdf" });
        assert.deepEqual(result.mobile, { touch: true, dark: true, ua: true });
        assert.equal(result.downloads, true);
        assert.match(
          result.blocked,
          /ELEMENT_OBSCURED: Obscured by another element: covered by dialog "Enter your origin"; its fields: "Where else."/,
        );
        assert.equal(result.ancestorHit, "clicked");
        assert.equal(result.innerChecked, true);
        assert.equal(result.plainHit, "clicked");
        assert.equal(result.plainChecked, true);
        assert.notEqual(result.ancestorTitle, "dialog-clicked");
        assert.equal(result.filtered, "Beta");
        assert.deepEqual(result.orTexts, ["Alpha", "Gamma"]);
        assert.equal(result.andCount, 1);
        assert.equal(result.typed, "phones");
        assert.deepEqual(result.rows, [
          { Model: "iPhone 16", Price: "69,900" },
          { Model: "iPhone 16 Plus", Price: "79,900" },
        ]);
        assert.ok(result.links.includes("Next page"));
        assert.deepEqual(result.parsed, [
          {
            title: "One result",
            url: "https://example.com/one",
            source: "example.com",
            snippet: "First snippet",
          },
        ]);
        const groups = await worker("Runtime.evaluate", {
          expression: `Promise.all(${JSON.stringify(result.tabIds)}.map((id) => chrome.tabs.get(id))).then((tabs) => [...new Set(tabs.map((tab) => tab.groupId))])`,
          awaitPromise: true,
          returnByValue: true,
        });
        assert.equal(groups.result.result.value.length, 1, "parallel tabs share one group");
        assert.notEqual(groups.result.result.value[0], -1);
      },
    );

    await t.test("form controls, one-call batches, overlays, media and challenges", async () => {
      const { stdout } = await run(
        process.execPath,
        [
          cli,
          "repl",
          "--session",
          "controls",
          `page = await browser.openTab(${JSON.stringify(siteUrl + "form")});
            const overlay = await page.overlays.dismiss();
            const titleAfter = await page.title();
            const fields = await page.controls.inspect();
            const directory = (await page.controls.directory({ query: "continue" })).map((row) => row.role + " " + row.label);
            const unchecked = await page.batch([{ action: "click", target: { role: "button", name: "Continue" } }]).then(() => "ran", (error) => error.message);
            const ambiguous = await page.batch([{ action: "read", target: { role: "radio" } }]).then(() => "ran", (error) => error.message);
            const batch = await page.batch([
              { action: "fill", target: { label: "Email" }, value: "a@b.co" },
              { action: "select", target: { label: "Country" }, value: "France" },
              { action: "check", target: { label: "I agree to the terms" } },
              { action: "fill", target: { label: "Notes" }, value: "Ring twice" },
              { action: "fill", target: { label: "Message" }, value: "Pasted in" },
              { action: "click", target: { role: "button", name: "Continue" } },
              { action: "read", target: { css: "#done" }, expect: "Thanks, a@b.co" },
            ]);
            const done = await page.textContent("#done");
            const message = await page.textContent("[aria-label=Message]");
            const media = await page.media.inspect();
            const blocked = await browser.openTab(${JSON.stringify(siteUrl + "challenge")});
            const challenges = await blocked.challenges();
            const state = await bu.state();
            console.log("RESULT " + JSON.stringify({ overlay, titleAfter, fields, directory, unchecked, ambiguous, steps: batch.steps.map((step) => step.id), done, message,
              media: media.summary, challenges: challenges.map((c) => c.kind + " " + c.provider), noted: /challenge: bot-check/.test(state) }))`,
        ],
        { env },
      );
      assert.match(stdout, /RESULT /, stdout);
      const result = JSON.parse(/RESULT (.*)/.exec(stdout)[1]);
      assert.deepEqual(result.overlay, {
        dismissed: [{ kind: "cookie", clicked: "Reject all" }],
      });
      assert.equal(result.titleAfter, "Signup rejected");
      const field = (label) => result.fields.find((row) => row.label === label);
      assert.equal(field("Email").required, true);
      assert.equal(field("Country").value, "Choose");
      assert.ok(field("Country").options.includes("France [fr]"));
      assert.equal(field("Free").checked, true);
      assert.equal(field("Pro").group, "Plan");
      assert.equal(field("I agree to the terms").checked, false);
      assert.equal(field("I agree to the terms").hidden, undefined);
      assert.deepEqual(
        [field("Seats").value, field("Seats").min, field("Seats").max],
        ["3", "1", "10"],
      );
      assert.equal(field("Notes").role, "textbox");
      assert.deepEqual(result.directory, ["button Continue"]);
      assert.match(result.unchecked, /ends with a check/);
      assert.match(result.ambiguous, /AMBIGUOUS: .*2 elements match/);
      assert.deepEqual(result.steps, ["1", "2", "3", "4", "5", "6", "7"]);
      assert.equal(result.message, "Pasted in");
      assert.equal(result.done, "Thanks, a@b.co from fr (agreed) Ring twice");
      assert.match(result.media, /nothing playing \(video paused/);
      assert.deepEqual(result.challenges, ["bot-check Cloudflare"]);
      assert.equal(result.noted, true);
    });

    await t.test(
      "network capture, page requests, page data, Markdown, fetch and the tab pool",
      async () => {
        const deals = siteUrl + "deals";
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "data",
            `page = await browser.openTab(${JSON.stringify(siteUrl)});
            await page.network.start();
            await page.goto(${JSON.stringify(deals)});
            await page.waitFor(() => document.readyState === "complete");
            let calls = [];
            for (let tries = 0; tries < 50 && !calls.some((call) => !call.loading); tries++) {
              calls = await page.network.list("/api/search");
              if (!calls.some((call) => !call.loading)) await new Promise((done) => setTimeout(done, 100));
            }
            const call = await page.network.get(calls[0].id);
            const body = await page.network.body(calls[0].id);
            const replayed = await page.replay(calls[0].id, { json: { page: 2 }, query: { q: "laptop" } });
            const requested = await page.request("/api/echo", { method: "POST", json: { a: 1 }, csrf: true });
            await page.network.stop();
            // A stopped recording can still be read and saved.
            const har = await page.network.har();
            const data = await page.data();
            const markdown = await page.markdown();
            const fetched = await browser.fetch(${JSON.stringify(siteUrl + "api/items")});
            const httpStatus = await page.status();
            const pooled = await browser.pool([1, 2, 3, 4].map((n) => ${JSON.stringify(siteUrl)} + "item/" + n),
              async (tab) => tab.title(), { concurrency: 2 });
            console.log("RESULT " + JSON.stringify({
              type: call.type, method: call.method, signature: call.requestHeaders["x-signature"],
              requestBody: JSON.parse(call.requestBody), initiator: call.initiator?.type,
              setCookie: Object.keys(call.responseHeaders).some((name) => name.toLowerCase() === "set-cookie"),
              bodyQuery: body.query, replayed: [replayed.json.query.q, replayed.json.body.page, replayed.json.body.q, replayed.json.signature],
              csrf: requested.json.csrf, harEntries: har.log.entries.some((entry) => entry.request.url.includes("/api/search")),
              jsonLd: data.jsonLd[0].name, next: data.nextData.props.pageProps.items[0].name,
              canonical: data.metadata.canonical, og: data.metadata.meta["og:title"],
              markdown, fetched: fetched.json.items.length, status: httpStatus,
              pooled: pooled.map((result) => result.ok && result.value),
            }));`,
          ],
          { env },
        );
        assert.match(stdout, /RESULT /, stdout);
        const result = JSON.parse(/RESULT (.*)/.exec(stdout)[1]);
        assert.equal(result.type, "Fetch");
        assert.equal(result.method, "POST");
        assert.equal(result.signature, "sig-1");
        assert.deepEqual(result.requestBody, { q: "phone", page: 1 });
        assert.equal(result.initiator, "script");
        assert.equal(result.setCookie, true);
        assert.deepEqual(result.bodyQuery, { q: "phone" });
        assert.deepEqual(result.replayed, ["laptop", 2, null, "sig-1"]);
        // The echoed CSRF token is a secret: the agent only ever sees its sealed handle.
        assert.match(result.csrf, /^graft-sealed:[a-z0-9]{12}$/);
        assert.equal(result.harEntries, true);
        assert.equal(result.jsonLd, "Phone");
        assert.equal(result.next, "Phone");
        assert.equal(result.canonical, "https://shop.example/deals");
        assert.equal(result.og, "Deals page");
        assert.match(result.markdown, /^# Deals/);
        assert.match(result.markdown, /Prices from \*\*today\*\* ?, see \[terms\]\(http/);
        assert.match(result.markdown, /- Phone\n- Laptop/);
        assert.match(result.markdown, /\| Item \| Price \|\n\| --- \| --- \|\n\| Phone \| 699 \|/);
        assert.match(result.markdown, /```\ncode block\n```/);
        assert.doesNotMatch(result.markdown, /Footer text|About/);
        assert.equal(result.fetched, 3);
        assert.equal(result.status, 200);
        assert.deepEqual(result.pooled, ["Item 1", "Item 2", "Item 3", "Item 4"]);
      },
    );

    await t.test(
      "page.read merges a thread, expands replies, waits and reports partial reads",
      async () => {
        const { stdout } = await run(
          process.execPath,
          [
            cli,
            "repl",
            "--session",
            "reading",
            `page = await browser.openTab(${JSON.stringify(siteUrl + "thread")});
            const markdown = await page.markdown();
            const cut = await page.markdown({max: 80});
            await page.evaluate(() => window.addLateReply(200));
            const read = await page.read({max: 4000});
            await page.evaluate(() => {
              const extra = document.createElement("p");
              extra.textContent = "Long content ".repeat(1200);
              document.querySelector("main").append(extra);
            });
            const small = await page.read({max: 2000});
            console.log("READ " + JSON.stringify({
              markdownReplies: markdown.includes("First reply") && markdown.includes("Second reply"),
              markdownLate: markdown.includes("Late reply"),
              markdownPartial: markdown.includes("[PARTIAL:") && markdown.includes("hidden behind Show more"),
              cutPartial: cut.includes("[PARTIAL:") && cut.includes("cut at 80"),
              readLate: read.markdown.includes("Late reply"),
              readHidden: read.markdown.includes("Hidden reply"),
              readCount: read.list && read.list.count,
              readComplete: read.list && read.list.complete,
              readPartial: read.partial,
              smallPartial: small.partial,
              smallArtifact: typeof small.artifact === "string",
              liked: await page.evaluate(() => document.title === "liked"),
            }));`,
          ],
          { env },
        );
        const result = JSON.parse(/READ (.*)/.exec(stdout)[1]);
        assert.equal(result.markdownReplies, true);
        assert.equal(result.markdownLate, false);
        assert.equal(result.markdownPartial, true);
        assert.equal(result.cutPartial, true);
        assert.equal(result.readLate, true);
        assert.equal(result.readHidden, true);
        assert.equal(result.readCount, 5);
        assert.equal(result.readComplete, true);
        assert.equal(result.readPartial, false);
        assert.equal(result.smallPartial, true);
        assert.equal(result.smallArtifact, true);
        assert.equal(result.liked, false);
      },
    );
  },
);
