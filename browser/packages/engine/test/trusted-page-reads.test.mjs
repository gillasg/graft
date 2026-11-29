import assert from "node:assert/strict";
import test from "node:test";

// The vault-fill lock lets Graft's own reads run, never code the agent wrote.
const { isTrustedReadExpression, preludeFunction } = await import("../dist/trusted-page-reads.js");
const { browserMediaChallengesApi } = await import("../dist/code-api-media-challenges.js");
const { browserFastApi } = await import("../dist/code-api-page.js");
const readers = await import("../dist/page-readers.js");
const { browserListApi } = await import("../dist/code-api-list.js");
const { browserScrollersApi } = await import("../dist/code-api-scrollers.js");

const challenge = preludeFunction(browserMediaChallengesApi, "__pageChallenge");
const selection = preludeFunction(browserFastApi, "__pageSelection");

test("built-in reads are trusted", () => {
  assert.ok(challenge && selection);
  assert.ok(isTrustedReadExpression(`(${challenge})()`));
  assert.ok(isTrustedReadExpression(`(${selection})()`));
  const list = preludeFunction(browserListApi, "__listStep");
  const scroller = preludeFunction(browserScrollersApi, "__scrollerStep");
  assert.ok(isTrustedReadExpression(`(${list})(null, {"max":5})`));
  assert.ok(isTrustedReadExpression(`(${scroller})({"max":5})`));
  assert.ok(isTrustedReadExpression(`(${readers.__readMarkdown})({"max":100})`));
  assert.ok(
    isTrustedReadExpression(`(${readers.__readPageData})(${readers.__readMetadata}, {"raw":true})`),
  );
});

test("agent code, or a built-in read with code in its arguments, is not", () => {
  const steal = "() => document.querySelector('input[type=password]').value";
  assert.equal(isTrustedReadExpression(`(${steal})()`), false);
  assert.equal(isTrustedReadExpression(`(${challenge})(${steal})`), false);
  assert.equal(isTrustedReadExpression(`(${challenge})(), (${steal})()`), false);
  assert.equal(isTrustedReadExpression(`(${challenge})()${steal}`), false);
  assert.equal(
    isTrustedReadExpression(`(${readers.__readMarkdown})({"max":1}, fetch('//x'))`),
    false,
  );
});
