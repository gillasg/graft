// End to end: bu.signIn() around a one-touch check — a check that is holding the form gets exactly
// one click and the sign-in goes through, and a check that stays is clicked once and then reported
// as a hand-off instead of being clicked again. Real Chrome, the built extension, a fake `bw` and
// the bridge CLI; local pages and fake passwords only.
import test from "node:test";
import assert from "node:assert/strict";
import { signinSkip, withSigninFixture } from "./helpers/signin-fixture.mjs";

test(
  "bu.signIn clicks a one-touch check once and hands off when it stays",
  { skip: signinSkip },
  async (t) => {
    await withSigninFixture(async ({ at, signIn, checkClicks }) => {
      await t.test(
        "a one-touch check holding the form gets one click, and the sign-in goes through",
        async () => {
          checkClicks.count = 0;
          const { result: answer } = await signIn(at("/signin/turnstile"));
          assert.equal(answer.signedIn, true, JSON.stringify(answer));
          assert.equal(answer.check, "passed");
          assert.equal(checkClicks.count, 1);
        },
      );

      await t.test("a check that stays is clicked once, then CAPTCHA says hand off", async () => {
        checkClicks.count = 0;
        const { result: answer } = await signIn(at("/signin/turnstile-stuck"));
        assert.equal(answer.reason, "CAPTCHA", JSON.stringify(answer));
        assert.equal(answer.check, "waiting");
        assert.match(answer.detail, /already clicked it once/);
        assert.equal(checkClicks.count, 1, "never a second click");
      });
    });
  },
);
