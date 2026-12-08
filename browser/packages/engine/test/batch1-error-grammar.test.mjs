// Actionability failures say exactly what is wrong and what to do: an element that keeps moving,
// a click point another element owns, a field that is readonly, aria-readonly, contenteditable=false
// or disabled. The shared codes survive; the detail is prescriptive.
import assert from "node:assert/strict";
import test from "node:test";

let page = {};
globalThis.chrome = {
  debugger: {
    sendCommand: async (_source, method, params = {}) => {
      const fn = String(params.functionDeclaration ?? "");
      if (method === "DOM.resolveNode") return { object: { objectId: "o1" } };
      if (method === "Runtime.callFunctionOn") {
        if (/^function nodeState|nodeState\(/.test(fn)) return { result: { value: page.state } };
        if (/^function hitPoint|hitPoint\(/.test(fn)) {
          page.hits ??= [];
          const next = page.hits.shift();
          return { result: { value: next ?? page.hit } };
        }
        if (/coveringElement/.test(fn)) return { result: { value: page.cover ?? "" } };
        return { result: { value: undefined } };
      }
      return {};
    },
    onEvent: { addListener() {} },
    onDetach: { addListener() {} },
  },
  tabs: { get: async () => ({}), onRemoved: { addListener() {} } },
  runtime: { onInstalled: { addListener() {} }, id: "x" },
};

const { actionablePoint } = await import("../dist/native-browser-input.js");

const clickable = { visible: true, enabled: true, editable: false, file: false, textEntry: false };

function reset() {
  page = { state: { ...clickable }, cover: "", hit: { x: 50, y: 20, hit: true } };
}

test("an element that never settles is moving, not blocked", async () => {
  reset();
  page.hits = Array.from({ length: 20 }, (_, index) => ({ x: 50 + index * 3, y: 20, hit: true }));
  await assert.rejects(actionablePoint({ tabId: 1 }, 5, false, false), (error) => {
    assert.equal(error.message, "ELEMENT_MOVING");
    assert.match(error.detail, /^Element is moving/);
    assert.match(error.detail, /wait for it to stop/i);
    return true;
  });
});

test("a steady cover at the click point is named", async () => {
  reset();
  page.hit = { x: 50, y: 20, hit: false, blockedBy: 'div "Subscribe"' };
  await assert.rejects(actionablePoint({ tabId: 1 }, 5, false, false), (error) => {
    assert.equal(error.message, "ELEMENT_OBSCURED");
    assert.match(error.detail, /^Obscured at click point by div "Subscribe"/);
    return true;
  });
});

test("a covered element with no named point falls back to the cover itself", async () => {
  reset();
  page.hit = { x: 50, y: 20, hit: false };
  page.cover = 'covered by dialog "Cookie settings"; act inside it';
  await assert.rejects(actionablePoint({ tabId: 1 }, 5, false, false), (error) => {
    assert.equal(error.message, "ELEMENT_OBSCURED");
    assert.match(error.detail, /^Obscured by another element: covered by dialog "Cookie settings"/);
    return true;
  });
});

for (const [facts, code, wording] of [
  [{ readonly: true, editable: false }, "TARGET_READONLY", /it is readonly/],
  [{ ariaReadonly: true, editable: false }, "TARGET_READONLY", /aria-readonly="true"/],
  [
    { contentEditable: false, textEntry: true, editable: false },
    "TARGET_READONLY",
    /contenteditable="false"/,
  ],
  [{ editable: false, textEntry: false }, "NOT_EDITABLE", /not a text field/],
]) {
  test(`a fill says why the field refuses typing: ${code} ${wording}`, async () => {
    page = {
      state: { ...clickable, ...facts, file: false, enabled: true, visible: true },
      cover: "",
      hit: { x: 1, y: 1, hit: true },
    };
    await assert.rejects(actionablePoint({ tabId: 1 }, 5, true, false), (error) => {
      assert.equal(error.message, code);
      assert.match(error.detail, wording);
      return true;
    });
  });
}

test("a disabled control is refused before any pointer event", async () => {
  reset();
  page.state = { ...clickable, enabled: false };
  await assert.rejects(actionablePoint({ tabId: 1 }, 5, false, false), (error) => {
    assert.equal(error.message, "TARGET_DISABLED");
    assert.match(error.detail, /^Control is disabled/);
    return true;
  });
});
