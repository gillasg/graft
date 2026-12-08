// End to end: whether a password survives is decided by what the page did (instant, slow, a
// refusal, a code step, a check-your-email wall, a redirect hop, a captcha), in real Chrome with the
// built extension, a fake `bw` recording what a save sent, and the bridge CLI. The pages are local
// and the passwords are fake: no real site and no real vault are touched.
import test from "node:test";
import assert from "node:assert/strict";
import { NEW } from "./vault-site.mjs";
import { vaultSkip, waitFor, withVaultFixture } from "./helpers/vault-fixture.mjs";

test(
  "a password the agent typed is saved only when the site took it",
  { skip: vaultSkip },
  async (t) => {
    await withVaultFixture(
      t,
      async ({ sub, cell, savedLogins, noWrites, fillAndSubmit, url, vault }) => {
        await sub("an instant success is saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/instant")));
          assert.match(stdout, /Account created|Welcome/, stdout);
          assert.doesNotMatch(
            stdout,
            new RegExp(NEW.password.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          );
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        });

        await sub("a slow success (the form stays about three seconds) is saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/slow")));
          assert.match(stdout, /saved/, stdout);
          await waitFor(async () => {
            assert.deepEqual(await savedLogins(), [
              { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
            ]);
          }, 12_000);
        });

        await sub("a refusal (the form stays with an error) is not saved", async () => {
          await vault.reset();
          await cell(fillAndSubmit(url("/vault/refused")));
          await noWrites();
        });

        await sub("a sign-up waiting on its email code saves once the code goes in", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/code-ok")));
          assert.match(stdout, /not saved yet/, stdout);
          await noWrites();
          const done = await cell(`
          await page.getByLabel("Code").fill("123456");
          await page.getByRole("button", { name: "Verify" }).click();
          await page.title()`);
          assert.match(done.stdout, /saved to Agent Accounts/, done.stdout);
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        });

        // Batch 3 (Stack Overflow, PyPI): both were saved before the account existed.
        await sub("a check-your-email wall is not saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/check-email")));
          assert.match(stdout, /not saved yet/, stdout);
          await noWrites();
        });

        // Batch 4 (Cloudflare, Backloggd): a passed Turnstile and a five-second redirect lost the save.
        await sub("a slow sign-up past a passed Turnstile is saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/slower")));
          assert.match(stdout, /saved to Agent Accounts/, stdout);
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        });

        // Batch 4 (Discogs): login.X → accounts.X through a blank page, then "check your email".
        await sub("a verify wall drawn after a redirect hop is not saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/hop-signup")));
          assert.match(stdout, /not saved yet/, stdout);
          await noWrites();
        });

        await sub("a captcha left on the page is not saved", async () => {
          await vault.reset();
          const { stdout } = await cell(fillAndSubmit(url("/vault/fastly")));
          assert.doesNotMatch(stdout, /saved to Agent Accounts/, stdout);
          await noWrites();
        });

        await sub("a code step that names a refusal is not saved", async () => {
          await vault.reset();
          await cell(fillAndSubmit(url("/vault/code-refused")));
          await noWrites();
        });

        await sub("a two-step sign-up saves only after its last step", async () => {
          await vault.reset();
          await cell(fillAndSubmit(url("/vault/join")));
          await noWrites();
          const { stdout } = await cell(`
          await page.getByLabel("Username").fill("new-user");
          await page.getByLabel("Full name").fill("New User");
          await page.getByRole("button", { name: "Create Account" }).click();
          await page.title()`);
          assert.match(stdout, /saved/, stdout);
          assert.deepEqual(await savedLogins(), [
            { username: NEW.username, password: NEW.password, host: "127.0.0.1" },
          ]);
        });
      },
    );
  },
);
