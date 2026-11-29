import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The page.challenges advice: one-touch checks get one human-like try, puzzles go to the user.
const src = readFileSync(new URL("../src/code-api-media-challenges.ts", import.meta.url), "utf8");
const body = src.slice(src.indexOf("var __CHALLENGE_ADVICE"), src.indexOf("var __challengeSeen"));
const advice = new Function(`${body}\nreturn __challengeAdvice;`)();

for (const evidence of ["checkbox", "Turnstile widget", "press-and-hold check"]) {
  test(`one-touch ${evidence}: one click or hold first, hand off only if still there`, () => {
    const text = advice({ kind: "captcha", evidence });
    assert.match(text, /once/);
    assert.match(text, /page\.clickAt/);
    assert.match(text, /page\.hold/);
    assert.match(text, /bu\.handoff\(message, \{wait: true\}\)/);
    assert.match(text, /Only if a puzzle/);
    assert.doesNotMatch(text, /Never solve or click/);
  });
}

for (const evidence of ["image challenge open", "hCaptcha widget", "puzzle", "DataDome check"]) {
  test(`interactive ${evidence}: hand off at once, never solve`, () => {
    const text = advice({ kind: "captcha", evidence });
    assert.match(text, /bu\.handoff\(message, \{wait: true\}\) at once/);
    assert.match(text, /Never try to solve/);
    assert.doesNotMatch(text, /page\.clickAt/);
  });
}

test("other kinds keep their own advice", () => {
  assert.match(advice({ kind: "rate-limit", evidence: "x" }), /Slow down/);
});

// __pageChallenge itself, run against a stand-in DOM: each widget gets its own provider, once.
const { browserMediaChallengesApi } = await import("../dist/code-api-media-challenges.js");
const { preludeFunction } = await import("../dist/trusted-page-reads.js");
const pageChallenge = preludeFunction(browserMediaChallengesApi, "__pageChallenge");
function challengesOn({ names = [], frames = [] }) {
  const iframes = frames.map((src) => ({
    src,
    getBoundingClientRect: () => ({ width: 300, height: 80 }),
  }));
  const document = {
    title: "Sign up",
    body: { innerText: "Create your account" },
    querySelector: (selector) => (names.some((name) => selector.includes(`"${name}"`)) ? {} : null),
    querySelectorAll: (selector) => (selector === "iframe" ? iframes : []),
  };
  const run = new Function(
    "document",
    "location",
    "getComputedStyle",
    `return (${pageChallenge})();`,
  );
  return run(document, { pathname: "/signup", search: "", hostname: "x.test" }, () => ({
    visibility: "visible",
  }));
}

test("h-captcha-response is hCaptcha, never reCAPTCHA", () => {
  assert.deepEqual(
    challengesOn({ names: ["h-captcha-response"] }).map((c) => [c.provider, c.evidence]),
    [["hCaptcha", "hCaptcha widget"]],
  );
});

test("cf-turnstile-response is Cloudflare Turnstile, never reCAPTCHA", () => {
  assert.deepEqual(
    challengesOn({
      names: ["cf-turnstile-response"],
      frames: ["https://challenges.cloudflare.com/x"],
    }).map((c) => [c.provider, c.evidence]),
    [["Cloudflare Turnstile", "Turnstile widget"]],
  );
});

test("g-recaptcha-response is a reCAPTCHA checkbox", () => {
  assert.deepEqual(
    challengesOn({ names: ["g-recaptcha-response"] }).map((c) => [c.provider, c.evidence]),
    [["reCAPTCHA", "checkbox"]],
  );
});

test("an open bframe wins over the checkbox, once", () => {
  assert.deepEqual(
    challengesOn({
      names: ["g-recaptcha-response"],
      frames: [
        "https://www.google.com/recaptcha/api2/anchor?k=1",
        "https://www.google.com/recaptcha/api2/bframe?k=1",
      ],
    }).map((c) => [c.provider, c.evidence]),
    [["reCAPTCHA", "image challenge open"]],
  );
});
