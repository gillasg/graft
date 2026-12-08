// End to end: bu.signIn() finds the form where real sites put it — an open shadow root, a
// same-origin iframe, a frame of another origin on the same site — and refuses a form that belongs
// to another site. Real Chrome, the built extension, a fake `bw` and the bridge CLI; local pages
// and fake passwords only.
import test from "node:test";
import assert from "node:assert/strict";
import { SIGNIN } from "./signin-site.mjs";
import { signinSkip, withSigninFixture } from "./helpers/signin-fixture.mjs";

test("bu.signIn finds forms in shadow roots and frames", { skip: signinSkip }, async (t) => {
  await withSigninFixture(async ({ at, signIn, seen }) => {
    await t.test("a form in an open shadow root signs in", async () => {
      seen.length = 0;
      const { result: answer, title } = await signIn(at("/signin/shadow"));
      assert.equal(answer.signedIn, true, JSON.stringify(answer));
      assert.equal(title, "Account");
      assert.deepEqual(seen, [
        { host: "127.0.0.1", email: SIGNIN.username, password: SIGNIN.password },
      ]);
    });

    await t.test("a form in a same-origin iframe signs in", async () => {
      seen.length = 0;
      const { result: answer } = await signIn(at("/signin/iframe"));
      assert.equal(answer.signedIn, true, JSON.stringify(answer));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].password, SIGNIN.password);
    });

    await t.test("a form in a cross-origin frame of the same site signs in", async () => {
      seen.length = 0;
      const { result: answer } = await signIn(at("/signin/auth-frame", "www.app.localhost"));
      assert.equal(answer.signedIn, true, JSON.stringify(answer));
      assert.deepEqual(seen, [
        { host: "auth.app.localhost", email: SIGNIN.username, password: SIGNIN.password },
      ]);
    });

    await t.test("a form in another site's frame gets nothing", async () => {
      seen.length = 0;
      const { result: answer } = await signIn(at("/signin/other-site-frame"));
      assert.equal(answer.signedIn, false);
      assert.equal(answer.reason, "FOREIGN_FORM", JSON.stringify(answer));
      assert.deepEqual(seen, []);
    });
  });
});
