// A blocked click names the exact layer covering the point: when the top element
// sits inside a dialog/menu, the error names that dialog (role + label), not a
// nameless pixel inside it.
import assert from "node:assert/strict";
import test from "node:test";
import { hitPoint } from "../dist/native-browser-input-page.js";

globalThis.innerWidth = 1000;
globalThis.innerHeight = 800;
globalThis.ShadowRoot = class ShadowRoot {};

class FakeEl {
  constructor({ attrs = {}, text = "", rect, parent = null, dialog = false, tagName = "DIV" }) {
    this._attrs = attrs;
    this._text = text;
    this._rect = rect ?? { left: 10, top: 10, width: 100, height: 30, right: 110, bottom: 40 };
    this.parentElement = parent;
    this.parentNode = parent;
    this._dialog = dialog;
    this.tagName = tagName;
    this.tabIndex = -1;
    this.innerText = text;
    this.textContent = text;
  }
  getAttribute(name) {
    return this._attrs[name] ?? null;
  }
  hasAttribute(name) {
    return name in this._attrs;
  }
  matches() {
    return false;
  }
  closest(selector) {
    if (!String(selector).includes("dialog")) return null;
    let node = this;
    while (node) {
      if (node._dialog) return node;
      node = node.parentElement;
    }
    return null;
  }
  getBoundingClientRect() {
    return this._rect;
  }
  contains(other) {
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parentElement;
    }
    return false;
  }
  querySelectorAll() {
    return [];
  }
  getRootNode() {
    return globalThis.__fakeRoot;
  }
}

test("a click covered by a dialog names the dialog, not the pixel inside it", () => {
  const dialog = new FakeEl({
    dialog: true,
    attrs: { role: "dialog", "aria-label": "Privacy settings" },
    tagName: "DIV",
  });
  const target = new FakeEl({ parent: dialog, tagName: "BUTTON", text: "Save" });
  const inner = new FakeEl({ parent: dialog, text: "We value your privacy" });
  dialog.parentElement = null;
  target.parentElement = dialog;
  inner.parentElement = dialog;
  globalThis.__fakeRoot = { elementFromPoint: () => dialog };
  const point = hitPoint.call(target);
  assert.equal(point.blockedBy, 'dialog "Privacy settings"');
});

test("a click covered by a plain layer still names that layer", () => {
  const layer = new FakeEl({ text: "Subscribe", tagName: "DIV" });
  const target = new FakeEl({ parent: layer, tagName: "BUTTON", text: "Save" });
  globalThis.__fakeRoot = { elementFromPoint: () => layer };
  const point = hitPoint.call(target);
  assert.equal(point.blockedBy, 'div "Subscribe"');
});
