// A click lands on the control a person would hit: Material's real input inside its styled host,
// a row's own visible action, the link or button around an icon. A javascript: submit link is
// recognised so the engine can run its code where a strict CSP would otherwise refuse the click.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const built = readFileSync(
  new URL("../dist/native-browser-input-page.js", import.meta.url),
  "utf8",
);

function source(name) {
  const start = built.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is in the built module`);
  let depth = 0;
  let seen = false;
  for (let index = start; index < built.length; index++) {
    if (built[index] === "{") {
      depth++;
      seen = true;
    } else if (built[index] === "}") {
      depth--;
      if (seen && depth === 0) return built.slice(start, index + 1);
    }
  }
  throw new Error(`${name} has no body`);
}

class FakeElement {
  constructor(tag, options = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = options.attrs ?? {};
    this.children = options.children ?? [];
    this.parent = options.parent ?? null;
    this.text = options.text ?? "";
    const box = options.box ?? { left: 0, top: 0, width: 100, height: 40 };
    this.box = { ...box, right: box.left + box.width, bottom: box.top + box.height };
    this.style = options.style ?? {};
    this.shadowRoot = null;
    this.onclick = options.onclick;
    this.tabIndex = options.tabIndex ?? -1;
    this.isConnected = true;
  }
  get parentElement() {
    return this.parent;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  hasAttribute(name) {
    return this.attrs[name] !== undefined;
  }
  get textContent() {
    return this.text;
  }
  get innerText() {
    return this.text;
  }
  getBoundingClientRect() {
    return this.box;
  }
  contains(other) {
    for (let node = other; node; node = node.parent) if (node === this) return true;
    return false;
  }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }
  matches(selector) {
    const parts = selector.split(",").map((part) => part.trim());
    const tag = this.tagName.toLowerCase();
    return parts.some((part) => {
      if (part === tag) return true;
      if (part.startsWith("[role=")) {
        const role = part.slice(7, -2);
        return this.attrs.role === role;
      }
      if (part === "a[href]") return tag === "a" && this.attrs.href !== undefined;
      if (part === "button") return tag === "button";
      const attribute = /^([a-z]*)\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(part);
      if (attribute) {
        const wantedTag = attribute[1] || "";
        if (wantedTag && tag !== wantedTag) return false;
        if (attribute[3] === undefined) return this.attrs[attribute[2]] !== undefined;
        return String(this.attrs[attribute[2]] ?? "") === attribute[3];
      }
      if (part.startsWith("mat-") || part.startsWith("[role")) return tag === part;
      return false;
    });
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  getRootNode() {
    return this.root ?? { elementFromPoint: () => null };
  }
  scrollIntoView() {}
  click() {
    this.clicked = true;
  }
}

function run(names, extra = {}) {
  const context = {
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: () => ({ visibility: "visible" }),
    ShadowRoot: class ShadowRoot {},
    ...extra,
  };
  vm.createContext(context);
  vm.runInContext(names.map(source).join("\n"), context);
  return context;
}

function withDocument(element, at) {
  element.root = { elementFromPoint: () => at };
  element.ownerDocument = { elementFromPoint: () => at };
  return element;
}

test("a Material checkbox acts on the real input inside it", () => {
  const input = new FakeElement("input", {
    attrs: { type: "checkbox" },
    box: { left: 10, top: 10, width: 20, height: 20 },
  });
  const host = new FakeElement("mat-checkbox", {
    children: [input],
    box: { left: 0, top: 0, width: 300, height: 60 },
  });
  input.parent = host;
  withDocument(host, input);
  withDocument(input, input);
  const { hitPoint } = run(["hitPoint"]);
  const point = hitPoint.call(host);
  assert.deepEqual({ x: point.x, y: point.y }, { x: 20, y: 20 });
  assert.equal(point.hit, true);
});

test("a row's own visible action is the click target", () => {
  const button = new FakeElement("button", {
    box: { left: 200, top: 10, width: 80, height: 30 },
  });
  const row = new FakeElement("li", {
    children: [button],
    box: { left: 0, top: 0, width: 400, height: 40 },
  });
  button.parent = row;
  withDocument(row, button);
  const { hitPoint } = run(["hitPoint"]);
  const point = hitPoint.call(row);
  assert.deepEqual({ x: point.x, y: point.y }, { x: 240, y: 25 });
});

test("an icon inside a link retargets to the link", () => {
  const icon = new FakeElement("span", {
    box: { left: 100, top: 100, width: 16, height: 16 },
  });
  const link = new FakeElement("a", {
    attrs: { href: "/next" },
    children: [icon],
    box: { left: 90, top: 90, width: 200, height: 40 },
  });
  icon.parent = link;
  withDocument(icon, link);
  const { hitPoint } = run(["hitPoint"]);
  const point = hitPoint.call(icon);
  assert.deepEqual({ x: point.x, y: point.y }, { x: 190, y: 110 });
});

test("a javascript: submit link is recognised from the element or its anchor", () => {
  const inner = new FakeElement("span");
  const anchor = new FakeElement("a", {
    attrs: { href: "javascript:void(submit())" },
    children: [inner],
  });
  inner.parent = anchor;
  const { javascriptHref } = run(["javascriptHref"]);
  assert.equal(javascriptHref.call(anchor), "javascript:void(submit())");
  assert.equal(javascriptHref.call(inner), "javascript:void(submit())");
  const plain = new FakeElement("a", { attrs: { href: "https://example.test/" } });
  assert.equal(javascriptHref.call(plain), null);
});

test("a covered target reports what sits at the point instead of throwing", () => {
  const target = new FakeElement("button", {
    box: { left: 10, top: 10, width: 100, height: 30 },
  });
  const cover = new FakeElement("div", { text: "Subscribe", attrs: { role: "dialog" } });
  withDocument(target, cover);
  const { framePoint } = run(["framePoint"]);
  const point = framePoint.call(target);
  assert.equal(point.reason, "covered");
  assert.match(point.blockedBy, /dialog "Subscribe"/);
});
