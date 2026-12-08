// End to end: the page handle bu.signIn() leaves behind stays bound after a failed sign-in, a site
// saved as phone-only hands off before anything is typed, and an emailed sign-in code finished with
// bu.fillCode is saved as an Agent Account. Real Chrome, the built extension, a fake `bw`, a local
// mail server and the bridge CLI; local pages and fake passwords only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentInbox, secretStoreFor } from "../packages/credentials/dist/index.js";
import { mailMessage, startMailServer } from "../packages/credentials/test/mail-server.mjs";
import { SIGNIN } from "./signin-site.mjs";
import { cli, result, run, signinSkip, withSigninFixture } from "./helpers/signin-fixture.mjs";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

test(
  "bu.signIn keeps the page handle, honours phone-only sites and saves an emailed sign-in",
  { skip: signinSkip },
  async (t) => {
    await withSigninFixture(async ({ at, signIn, seen, home, env }) => {
      await t.test("the page handle stays bound after a failed sign-in", async () => {
        for (const path of ["/signin/plain", "/signin/dead"]) {
          const { result: answer, extra } = await signIn(
            at(path),
            `var extra = await page.evaluate(() => location.pathname);`,
          );
          assert.equal(answer.signedIn, false, JSON.stringify(answer));
          assert.equal(extra, path);
        }
      });

      await t.test(
        "a site saved as phone-only hands off at once; nothing is typed or sent",
        async () => {
          seen.length = 0;
          const { result: answer, extra } = await signIn(
            at("/signin/shadow"),
            `var extra = await bu.saveAccount({method: "password", account: ${JSON.stringify(SIGNIN.username)}});`,
            `var saved = await bu.saveAccount({method: "phone-only", account: ${JSON.stringify(SIGNIN.username)}});
            if (!saved.saved) throw new Error("not saved " + JSON.stringify(saved));`,
          );
          assert.equal(answer.signedIn, false);
          assert.equal(answer.reason, "PHONE_ONLY", JSON.stringify(answer));
          assert.equal(answer.method, "phone-only");
          assert.deepEqual(seen, [], "no login reached the site");
          assert.equal(extra.method, "password", "the method can be changed back");
        },
      );

      await t.test(
        "an email-code sign-in finished with bu.fillCode is saved as an Agent Account",
        async () => {
          const mail = await startMailServer();
          process.env.GRAFT_KEYCHAIN_HELPER = env.GRAFT_KEYCHAIN_HELPER;
          const inbox = new AgentInbox(home, secretStoreFor(home), { pollMs: 100 });
          await inbox.connect({
            address: "agent@example.org",
            password: "app-pass",
            preset: "custom",
            imap: { host: "127.0.0.1", port: mail.imapPort, security: "plain" },
            smtp: { host: "127.0.0.1", port: mail.smtpPort, security: "plain" },
            tier: "otp_verification",
          });
          const email = "otp-user@example.org";
          seen.length = 0;
          try {
            const deliver = sleep(4_000).then(() =>
              mail.add(
                mailMessage({
                  from: "Login <noreply@app.localhost>",
                  subject: "Your login code",
                  text: "Your one-time code is 739214.",
                }),
              ),
            );
            const { stdout } = await run(
              process.execPath,
              [
                cli,
                "repl",
                "--session",
                "signin",
                "--timeout",
                "90000",
                `page = await browser.openTab(${JSON.stringify(at("/signin/otp", "www.app.localhost"))}, { newTab: true });
                await page.getByLabel("Email").fill(${JSON.stringify(email)});
                await page.getByRole("button", { name: "Continue" }).click();
                await page.waitForURL(/otp-code/);
                const filled = await bu.fillCode({ waitMs: 60000 });
                console.log("FILLED " + JSON.stringify(filled));`,
              ],
              { env },
            );
            await deliver;
            const filled = result(stdout, "FILLED");
            assert.equal(filled.filled, true, JSON.stringify(filled));
            assert.equal(filled.saved, "saved", JSON.stringify(filled));
            assert.ok(seen.length === 0, "no password went anywhere");
            assert.ok(!stdout.includes("739214"), "the code never reaches agent output");
            const index = JSON.parse(await readFile(join(home, "agent-vault.json"), "utf8"));
            const entry = index.entries.find((item) => item.username === email);
            assert.ok(entry, JSON.stringify(index.entries));
            assert.equal(entry.authMethod, "email-otp");
            assert.equal(entry.host, "app.localhost");
          } finally {
            await mail.close();
          }
        },
      );
    });
  },
);
