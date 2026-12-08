// End to end: what bu.signIn() reports when the page itself answers — a form that does not react,
// a captcha holding the form back, a wrong password the site names, a puzzle that is never clicked,
// and a page whose "Login" div sits beside a passed one-touch check. Real Chrome, the built
// extension, a fake `bw` and the bridge CLI; local pages and fake passwords only.
import test from "node:test";
import assert from "node:assert/strict";
import { SIGNIN } from "./signin-site.mjs";
import { signinSkip, withSigninFixture } from "./helpers/signin-fixture.mjs";

test(
  "bu.signIn reads what the page did: dead forms, captchas and refusals",
  { skip: signinSkip },
  async (t) => {
    await withSigninFixture(async ({ at, signIn, seen, checkClicks }) => {
      await t.test(
        "a form that does not react is SUBMIT_NO_EFFECT and keeps the email",
        async () => {
          const { result: answer, extra } = await signIn(
            at("/signin/dead"),
            `var extra = await page.evaluate(() => document.querySelector("input[type=email]").value);`,
          );
          assert.equal(answer.reason, "SUBMIT_NO_EFFECT", JSON.stringify(answer));
          assert.match(answer.detail, /didn't react/);
          assert.equal(extra, SIGNIN.username);
        },
      );

      await t.test("a form a captcha holds back is CAPTCHA, not SUBMIT_NO_EFFECT", async () => {
        const { result: answer } = await signIn(at("/signin/captcha"));
        assert.equal(answer.signedIn, false);
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.match(answer.detail, /Turnstile/);
      });

      // Chess.com 1ecaa5ce: a wrong password came back as signedIn: true.
      await t.test("a page that says the password is incorrect is never signedIn", async () => {
        seen.length = 0;
        const { result: answer } = await signIn(at("/signin/refuses"));
        assert.equal(answer.signedIn, false, JSON.stringify(answer));
        assert.equal(answer.reason, "SAVED_LOGIN_REJECTED", JSON.stringify(answer));
        assert.match(answer.detail, /password is incorrect/);
        assert.equal(seen.length, 1, "the login was submitted once");
      });

      await t.test("a puzzle on the page is never clicked", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/puzzle"));
        assert.equal(answer.signedIn, false);
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.equal(checkClicks.count, 0);
      });

      // Batch 4 (AniList): CAPTCHA twice with no click, because the "Login" div was never clicked.
      await t.test("a div Login beside a passed Turnstile signs in, not CAPTCHA", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/div-submit"));
        assert.equal(answer.signedIn, true, JSON.stringify(answer));
        assert.equal(checkClicks.count, 0, "a passed check is not clicked");
      });
    });
  },
);
