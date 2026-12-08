// End to end: every shape a site takes a new password in (a button that does not say submit, a
// pointer click, Enter, an app that swaps the screen, a confirmation field), the remembered-account
// chooser and its refused-login hand-off, a locked password manager, and plain pop-up clicks — in
// real Chrome with the built extension, a fake `bw` recording what a save sent, and the bridge
// CLI. The pages are local and the passwords are fake: no real site and no real vault are touched.
import test from "node:test";
import assert from "node:assert/strict";
import { NEW, SAVED } from "./vault-site.mjs";
import {
  answerHandoff,
  handoffTargets,
  result,
  vaultSkip,
  waitFor,
  withVaultFixture,
} from "./helpers/vault-fixture.mjs";

test(
  "a new password and every way a site takes a login save exactly once",
  { skip: vaultSkip },
  async (t) => {
    await withVaultFixture(
      t,
      async ({ sub, cell, writes, savedLogins, fillAndSubmit, url, vault, profile }) => {
        await sub(
          "after bu.newPassword the agent still reads and finishes its sign-up",
          async () => {
            await vault.reset();
            const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/signup-terms"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          const made = await bu.newPassword();
          const state = await bu.state();
          const read = await page.read();
          const challenges = await page.challenges();
          const stolen = await page.evaluate(() => document.querySelector("input[type=password]").value).then(() => "read", (e) => String(e.message).split(":")[0]);
          // Graft's own locator reads still run (PyPI: boundingBox on the captcha was refused).
          const terms = page.getByLabel("I agree to the terms");
          const box = await terms.boundingBox();
          const located = { box: Boolean(box && box.width > 0), visible: await terms.isVisible(), count: await page.locator("input[type=password]").count(), frames: Array.isArray(await page.frames().map((f) => f.url)) };
          const typed = await page.locator("input[type=password]").inputValue().then(() => "read", (e) => String(e.message).split(":")[0]);
          await terms.click();
          await page.getByRole("button", { name: "Continue" }).click();
          console.log("SIGNUP " + JSON.stringify({ filled: made.filled, state: state.includes("I agree"), read: String(read.text ?? "").includes("Create account"), challenges: challenges.map((c) => c.provider), stolen, located, typed, title: await page.title() }));`);
            const found = /SIGNUP (.*)/.exec(stdout);
            assert.ok(found, stdout);
            const answer = JSON.parse(found[1]);
            assert.equal(answer.filled, 1, stdout);
            assert.equal(answer.state, true, stdout);
            assert.equal(answer.read, true, stdout);
            assert.deepEqual(answer.challenges, ["hCaptcha"], stdout);
            assert.notEqual(answer.stolen, "read", "agent code never reads the vault password");
            assert.match(answer.stolen, /SECRET_ON_PAGE|CHROME_ERROR/, stdout);
            assert.deepEqual(
              answer.located,
              { box: true, visible: true, count: 1, frames: true },
              stdout,
            );
            assert.match(answer.typed, /SECRET_ON_PAGE|CHROME_ERROR/, "inputValue stays refused");
            assert.equal(answer.title, "Welcome", stdout);
          },
        );

        // Batch 5 (CodePen): the login was saved with an empty username.
        await sub("a username typed after bu.newPassword is saved with the login", async () => {
          await vault.reset();
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/password-first"))}, { newTab: true });
          await page.getByLabel("Your Name").fill("New User");
          await bu.newPassword();
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.getByLabel("Choose a username").fill("graft-new");
          await page.getByRole("button", { name: "Submit" }).click();
          await page.title()`);
          assert.match(stdout, /saved to Agent Accounts/, stdout);
          const [saved] = await savedLogins();
          assert.equal(saved.username, "graft-new", stdout);
        });

        // Batch 5 (Chess.com): a hidden random username suggestion was saved instead of the email.
        await sub("a hidden username suggestion is not saved as the login", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/hidden-suggestion")));
          assert.match(stdout, /saved to Agent Accounts/, stdout);
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        });

        await sub("a button that does not say submit still saves", async () => {
          await vault.reset();
          const { stdout } = await cell(
            fillAndSubmit(
              url("/vault/button"),
              "await page.getByRole('button', { name: \"Let's go\" }).click()",
            ),
          );
          assert.match(stdout, /Account created/, stdout);
          assert.equal((await writes()).length, 1);
          assert.equal((await savedLogins())[0].password, NEW.password);
        });

        await sub("a pointer click on a plain button saves", async () => {
          await vault.reset();
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/pointer"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").fill(${JSON.stringify(NEW.password)});
          const box = await page.locator("#go").boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.title()`);
          assert.match(stdout, /Account created/, stdout);
          assert.equal((await writes()).length, 1);
          assert.equal((await savedLogins())[0].password, NEW.password);
        });

        await sub("Enter on the password field saves", async () => {
          await vault.reset();
          const { stdout } = await cell(
            fillAndSubmit(url("/vault/enter"), "await page.keyboard.press('Enter')"),
          );
          assert.match(stdout, /Account created/, stdout);
          assert.equal((await writes()).length, 1, stdout);
          assert.equal((await savedLogins())[0].password, NEW.password);
        });

        await sub("an app that removes the field without navigating saves", async () => {
          await vault.reset();
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/spa"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").pressSequentially(${JSON.stringify(NEW.password)});
          await page.getByRole("button", { name: "Continue" }).click();
          await page.title()`);
          assert.match(stdout, /Account created/, stdout);
          assert.equal((await writes()).length, 1, stdout);
          assert.equal((await savedLogins())[0].password, NEW.password);
        });

        await sub("a new password with a confirmation is saved once", async () => {
          await vault.reset();
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/confirm"))}, { newTab: true });
          await page.getByLabel("Email").fill(${JSON.stringify(NEW.username)});
          await page.locator("#password").fill(${JSON.stringify(NEW.password)});
          await page.locator("[name=confirm_password]").fill(${JSON.stringify(NEW.password)});
          await page.getByRole("button", { name: "Continue" }).click();
          await page.title()`);
          assert.match(stdout, /Account created/, stdout);
          assert.equal((await writes()).length, 1, JSON.stringify(await writes()));
          assert.equal((await savedLogins())[0].password, NEW.password);
        });

        await sub("bu.signIn passes an account chooser and signs in", async () => {
          await vault.reset([vault.login(SAVED.username, SAVED.password, url("/vault/chooser"))]);
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/chooser"))}, { newTab: true });
          const signed = await bu.signIn({ account: ${JSON.stringify(SAVED.username)} });
          console.log("SIGNIN " + JSON.stringify(signed));
          await page.title()`);
          const signed = result(stdout, "SIGNIN");
          assert.equal(signed.signedIn, true, stdout);
          assert.equal(signed.account, SAVED.username, stdout);
          assert.match(stdout, /Signed in/, stdout);
        });

        await sub("a refused saved login is named stale, not retried blind", async () => {
          await vault.reset([
            vault.login(SAVED.username, "fake-stale-Passw0rd!", url("/vault/chooser")),
          ]);
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/chooser/rejected"))}, { newTab: true });
          const signed = await bu.signIn({ account: ${JSON.stringify(SAVED.username)} });
          console.log("SIGNIN " + JSON.stringify(signed))`);
          const signed = result(stdout, "SIGNIN");
          assert.equal(signed.signedIn, false, stdout);
          assert.equal(signed.reason, "SAVED_LOGIN_REJECTED", stdout);
        });

        await sub("a locked manager offers the unlock hand-off, and Done saves it", async () => {
          await vault.reset();
          await vault.lock();
          // An earlier instant-success tab can still be open (CI's slower run keeps it just under
          // the idle-tab cleanup); only the tab this cell opens carries the new hand-off.
          const before = await handoffTargets(profile, url("/vault/instant"));
          const pending = cell(fillAndSubmit(url("/vault/instant")), "vault-locked");
          await answerHandoff(profile, url("/vault/instant"), () => vault.unlock(), before);
          const { stdout } = await pending;
          assert.match(stdout, /unlocked it and the login was saved/, stdout);
          await waitFor(async () => {
            assert.deepEqual(await savedLogins(), [
              { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
            ]);
          }, 12_000);
        });

        await sub("plain clicks still open target=_blank and window.open tabs", async () => {
          const { stdout } = await cell(`
          page = await browser.openTab(${JSON.stringify(url("/vault/popups"))}, { newTab: true });
          const before = new Set((await browser.tabs()).map((tab) => tab.id));
          await page.locator("#blank").click();
          await new Promise((done) => setTimeout(done, 1200));
          await page.locator("#win").click();
          await new Promise((done) => setTimeout(done, 1200));
          const fresh = (await browser.tabs()).filter((tab) => !before.has(tab.id)).map((tab) => tab.url);
          console.log("POPUPS " + JSON.stringify(fresh))`);
          const fresh = result(stdout, "POPUPS");
          assert.ok(
            fresh.some((tab) => tab.endsWith("/vault/popup-one")),
            stdout,
          );
          assert.ok(
            fresh.some((tab) => tab.endsWith("/vault/popup-two")),
            stdout,
          );
        });
      },
    );
  },
);
