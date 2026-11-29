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
