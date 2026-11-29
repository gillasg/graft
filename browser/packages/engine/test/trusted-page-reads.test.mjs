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

// Batch 3 (Docker Hub, PyPI): page.locator(css).first().fill() picks its element in the page and
// page.waitForLoadState() waits on the load state; both were refused while the vault's new
// password sat in the form, so the agent could not finish its own sign-up.
test("first()/nth() picks, their clean-up and load-state waits are trusted", () => {
  const src = browserPlaywrightApi;
  const anonymous = (text) => text.replace(/(^|[(,]\s*)function\s+[\w$]+\s*\(/g, "$1function (");
  const pieces = ["__resolveInPage", "__locatorRead", "__pickInPage"].map((name) =>
    preludeFunction(src, name),
  );
  const read = new Function(
    "browser",
    "__spec",
    pieces.join("\n") + "\nreturn (t, e, a) => __locatorRead(t, e, undefined, __pickInPage, a);",
  )({ page: () => ({ inspect: (expression) => anonymous(expression) }) }, (element) => element);
  const spec = { kind: "query", by: "css", value: 'input[type="email"]' };
  const pick = read({ tabId: 1 }, spec, { index: 0, visibleFirst: true, nonce: "abc123" });
  assert.ok(isTrustedReadExpression(pick), "the pick");
  assert.equal(isTrustedReadExpression(pick.replace("return {x, y};", "return el.value;")), false);
  const unstamp =
    "document.querySelectorAll(" +
    JSON.stringify('[data-v-9e2f41c7="abc123"]') +
    ').forEach((el) => el.removeAttribute("data-v-9e2f41c7"))';
  const target = { tabId: 1 };
  assert.ok(isTrustedRead({ op: "evaluate", target, expression: unstamp }));
  assert.equal(
    isTrustedRead({ op: "evaluate", target, expression: unstamp.replace("removeAttribute", "x") }),
    false,
  );
  for (const expression of [
    "(() => document.readyState !== 'loading')()",
    "(() => document.readyState === 'complete')()",
  ]) {
    assert.ok(isTrustedRead({ op: "waitFor", target, expression, timeoutMs: 5000 }), expression);
  }
  const steal = "(() => document.querySelector('input[type=password]').value.length > 0)()";
  assert.equal(isTrustedRead({ op: "waitFor", target, expression: steal, timeoutMs: 5000 }), false);
});

// Batch 4 (Chess.com): bu.clear() was refused while a vault password sat in the sign-up form,
// so the agent could not close the layer over the Continue button.
test("bu.clear()'s overlay reads are trusted; agent code with the same token is not", async () => {
  const { browserControlsApi } = await import("../dist/code-api-controls.js");
  const overlay = preludeFunction(browserControlsApi, "__pageOverlay");
  const present = preludeFunction(browserControlsApi, "__overlayPresent");
  assert.ok(overlay && present);
  assert.ok(isTrustedReadExpression(`(${overlay})({"token":"o1","accept":false})`));
  assert.ok(isTrustedReadExpression(`(${present})("o1")`));
  const steal = "(t) => document.querySelector('input[type=password]').value";
  assert.equal(isTrustedReadExpression(`(${steal})("o1")`), false);
});
