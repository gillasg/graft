import assert from "node:assert/strict";
import test from "node:test";

// Any chrome.* call is a no-op: these tests drive the pure decision code with fakes.
function stub() {
  const cache = new Map();
  return new Proxy(function () {}, {
    get: (_, key) => {
      if (key === "then") return undefined;
      if (!cache.has(key)) cache.set(key, stub());
      return cache.get(key);
    },
    apply: () => Promise.resolve(undefined),
  });
}
globalThis.chrome = stub();

const { chooseMethod } = await import("../dist/native-browser-signin-method.js");
const { clickOneTouchOnce, FIND_ONE_TOUCH, CHECK_STATE, waitForCheck } =
  await import("../dist/native-browser-signin-check.js");
const { googleSignIn, FIND_GOOGLE_BUTTON } =
  await import("../dist/native-browser-signin-google.js");
const { captchaDetail } = await import("../dist/native-browser-signin.js");

const sleep = async () => {};

test("the saved method decides the path: the named account's, else the newest, else the asked one", () => {
  const saved = [
    { id: "a", username: "new@x.io", authMethod: "google" },
    { id: "b", username: "old@x.io", authMethod: "email-otp" },
  ];
  assert.equal(chooseMethod(saved, undefined, undefined).authMethod, "google");
  assert.equal(chooseMethod(saved, "OLD@x.io", undefined).authMethod, "email-otp");
  assert.equal(chooseMethod([], undefined, undefined), undefined, "nothing saved: password path");
  const asked = chooseMethod([], "me@gmail.com", "google");
  assert.deepEqual(asked, { id: "", username: "me@gmail.com", authMethod: "google" });
  assert.equal(chooseMethod(saved, undefined, "not-a-method").authMethod, "google");
});

function oneTouch(scan, states) {
  const clicks = [];
  return {
    clicks,
    deps: {
      scan: async () => scan,
      click: async (x, y) => clicks.push([x, y]),
      state: async () => states.shift() ?? "waiting",
      sleep,
      waitMs: 50,
    },
  };
}

test("a Turnstile or reCAPTCHA checkbox gets exactly one click, then waits for it to clear", async () => {
  const run = oneTouch({ kind: "turnstile", x: 40, y: 300 }, ["waiting", "passed"]);
  assert.equal(await clickOneTouchOnce(run.deps), "passed");
  assert.deepEqual(run.clicks, [[40, 300]]);
  const stays = oneTouch({ kind: "recaptcha", x: 30, y: 200 }, []);
  assert.equal(await clickOneTouchOnce(stays.deps), "waiting");
  assert.equal(stays.clicks.length, 1, "never a second click");
});

test("a puzzle (image grid, slider, audio, hCaptcha) is never clicked", async () => {
  const puzzle = oneTouch({ kind: "puzzle" }, []);
  assert.equal(await clickOneTouchOnce(puzzle.deps), "puzzle");
  assert.equal(puzzle.clicks.length, 0);
  const none = oneTouch({ kind: "none" }, []);
  assert.equal(await clickOneTouchOnce(none.deps), "none");
  assert.equal(none.clicks.length, 0);
  // A puzzle that opens after the click stops the wait at once.
  const opened = oneTouch({ kind: "recaptcha", x: 1, y: 1 }, ["puzzle"]);
  assert.equal(await clickOneTouchOnce(opened.deps), "puzzle");
  assert.equal(opened.clicks.length, 1);
});

test("the page-side finder treats hCaptcha and puzzle frames as puzzles", () => {
  assert.match(FIND_ONE_TOUCH, /hcaptcha/);
  assert.match(FIND_ONE_TOUCH, /bframe/);
  assert.match(FIND_ONE_TOUCH, /challenges\.cloudflare\.com/);
});

// A page whose only trace of the check is what querySelectorAll finds (no shadow roots, frames).
function checkStateOn(found) {
  const document = {
    querySelectorAll: (selector) =>
      selector === "*"
        ? []
        : Object.entries(found)
            .filter(([key]) => selector.includes(key))
            .flatMap(([, els]) => els),
  };
  return new Function("document", "return " + CHECK_STATE)(document);
}

// Batch 5 (AniList): Turnstile's iframe sits in a closed shadow root, so the check read "passed"
// while it still said "Verifying...", the form went without a token and AniList refused it.
test("a Turnstile answer field still empty is a check still waiting", () => {
  assert.equal(checkStateOn({ "cf-turnstile-response": [{ value: "" }] }), "waiting");
  assert.equal(checkStateOn({ "cf-turnstile-response": [{ value: "token" }] }), "passed");
  assert.equal(checkStateOn({}), "passed");
});

test("before a submit, a check still verifying gets time to issue its token", async () => {
  const states = ["waiting", "waiting", "passed"];
  assert.equal(await waitForCheck(async () => states.shift(), 5_000, sleep), "passed");
  assert.equal(states.length, 0);
  assert.equal(await waitForCheck(async () => "waiting", 0, sleep), "waiting");
});

test("after its one click, a CAPTCHA tells the agent to hand off, not to click again", () => {
  assert.match(
    captchaDetail("a Cloudflare Turnstile one-touch check", "waiting"),
    /already clicked it once/,
  );
  assert.match(captchaDetail("a reCAPTCHA checkbox", "puzzle"), /bu\.handoff/);
  assert.match(captchaDetail("a reCAPTCHA checkbox"), /page\.clickAt/);
});

function google({ button = { x: 10, y: 20 }, screens = [], settled = [], calm = true } = {}) {
  const clicks = [];
  let shown = 0;
  return {
    clicks,
    deps: {
      findButton: async () => button ?? undefined,
      clickSite: async (point) => clicks.push(["site", point]),
      googleTab: async () => (shown < screens.length ? 77 : undefined),
      scanGoogle: async () => screens[shown++] ?? { kind: "other" },
      clickGoogle: async (tab, point) => clicks.push(["google", tab, point.email ?? "consent"]),
      settled: async () => settled.shift() ?? calm,
      fedcmAccount: () => undefined,
      sleep,
      timeoutMs: 2_000,
    },
  };
}

test("Continue with Google picks the profile's only Google account, consents and signs in", async () => {
  const run = google({
    screens: [
      { kind: "chooser", accounts: [{ email: "agent@gmail.com", x: 5, y: 5 }] },
      { kind: "consent", x: 9, y: 9 },
    ],
  });
  const result = await googleSignIn(run.deps, undefined);
  assert.deepEqual(result, { signedIn: true, account: "agent@gmail.com" });
  assert.deepEqual(
    run.clicks.map((click) => click[0] + ":" + (click[2] ?? "")),
    ["site:", "google:agent@gmail.com", "google:consent"],
  );
});

test("several Google accounts ask the agent to choose; the named one is picked", async () => {
  const accounts = [
    { email: "a@gmail.com", x: 1, y: 1 },
    { email: "b@gmail.com", x: 2, y: 2 },
  ];
  const choose = await googleSignIn(google({ screens: [{ kind: "chooser", accounts }] }).deps);
  assert.equal(choose.reason, "CHOOSE_ACCOUNT");
  assert.deepEqual(choose.accounts, ["a@gmail.com", "b@gmail.com"]);
  const named = google({ screens: [{ kind: "chooser", accounts }] });
  const picked = await googleSignIn(named.deps, "B@gmail.com");
  assert.equal(picked.account, "b@gmail.com");
  assert.equal(picked.signedIn, true);
});

test("Google asking for a password, or no Google button, hands off without typing anything", async () => {
  const password = await googleSignIn(google({ screens: [{ kind: "password" }] }).deps);
  assert.equal(password.reason, "GOOGLE_SIGN_IN_NEEDED");
  const none = google({ button: null });
  const missing = await googleSignIn(none.deps);
  assert.equal(missing.reason, "NO_GOOGLE_BUTTON");
  assert.equal(none.clicks.length, 0);
});

test("a page between two documents is not taken for a finished sign-in", async () => {
  const run = google({ settled: [true, false, true, true] });
  run.deps.timeoutMs = 2_000;
  const result = await googleSignIn(run.deps);
  assert.equal(result.signedIn, true);
  const never = google({ calm: false });
  never.deps.timeoutMs = 30;
  const stuck = await googleSignIn(never.deps);
  assert.equal(stuck.reason, "GOOGLE_NO_EFFECT");
});

test("the Google button finder knows the words, Google's button frame and common markup", () => {
  assert.match(FIND_GOOGLE_BUTTON, /continue\|sign \?in/);
  assert.match(FIND_GOOGLE_BUTTON, /accounts\.google\.com\/gsi\/button/);
});
