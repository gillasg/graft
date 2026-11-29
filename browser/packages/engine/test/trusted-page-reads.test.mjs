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

// Locator reads (Batch 2, PyPI): page.locator(css).boundingBox() on a page holding a vault-filled
// password was refused, so the agent could not reach the captcha box.
const { browserPlaywrightApi } = await import("../dist/code-api-playwright.js");
const { isTrustedRead } = await import("../dist/trusted-page-reads.js");
const { FRAME_TEXT_READ } = await import("../dist/trusted-locator-reads.js");
const { browserReadApi } = await import("../dist/code-api-read.js").catch(() => ({}));

function locatorFor(spec, index) {
  const src = browserPlaywrightApi;
  const pieces = ["__resolveInPage", "__locatorRead", "__extendLocator"].map((name) =>
    preludeFunction(src, name),
  );
  const anonymous = (text) => text.replace(/(^|[(,]\s*)function\s+[\w$]+\s*\(/g, "$1function (");
  const make = new Function(
    "browser",
    "__spec",
    "__waitStateName",
    "__waitUntil",
    pieces.join("\n") + "\nreturn __extendLocator;",
  );
  const extend = make(
    { page: () => ({ inspect: (expression) => anonymous(expression) }) },
    (element) => element,
    (state) => state || "visible",
    (fn) => fn(),
  );
  return extend({ tabId: 1 }, spec, {}, index);
}

test("built-in locator reads are trusted, value reads and agent code are not", () => {
  const spec = { kind: "query", by: "css", value: 'iframe[title*="checkbox" i]' };
  for (const index of [undefined, 0, -1]) {
    const locator = locatorFor(spec, index);
    for (const read of ["boundingBox", "count", "isVisible", "innerText", "waitFor"])
      assert.ok(isTrustedReadExpression(locator[read]()), `${read} ${index}`);
    assert.ok(isTrustedReadExpression(locator.getAttribute("title")));
    assert.equal(isTrustedReadExpression(locator.inputValue()), false);
    assert.equal(
      isTrustedReadExpression(locator.evaluate((el) => el.value)),
      false,
      "evaluate(fn) is agent code",
    );
  }
  const box = locatorFor(spec).boundingBox();
  const steal = box.replace("return null;", "return document.querySelector('input').value;");
  assert.equal(isTrustedReadExpression(steal), false);
  const smuggled = box.replace('"value":', '"x":(()=>1)(),"value":');
  assert.equal(isTrustedReadExpression(smuggled), false);
});

test("page.read's frame text is trusted in a frame, other frame code is not", () => {
  if (browserReadApi) assert.ok(browserReadApi.includes(FRAME_TEXT_READ));
  const frame = { op: "frames", target: { tabId: 1 }, action: "evaluate", frameId: 2 };
  assert.ok(isTrustedRead({ ...frame, expression: FRAME_TEXT_READ }));
  assert.equal(
    isTrustedRead({ ...frame, expression: "document.querySelector('input').value" }),
    false,
  );
});
