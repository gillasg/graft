// Secret token shapes are masked in glance and step output even when they sit in a plain
// text or textarea field (a token-creation dialog that is not a password input), and the
// controlled-tab edge glow is a subtle purple instead of a harsh white.
import assert from "node:assert/strict";
import test from "node:test";
import { browserGlanceApi, readGlance } from "../dist/code-api-glance.js";
import { cellResultFields } from "../dist/code-runtime-cell.js";
import { CURSOR_TOKEN_CSS, CURSOR_VARS } from "../dist/cursor-mark.js";
import { maskTokenPatternsInValue } from "../dist/token-patterns.js";
import { hideSecrets, maskTokenPatterns, scrubSecrets } from "../dist/native-browser-secrets.js";

const HF = "hf_" + "aB3".repeat(10); // 30 chars after the prefix
const SK = "sk-" + "x9_-Q".repeat(6);
const GHP = "ghp_" + "cD4".repeat(10);
const PAT = "github_pat_" + "eF5_".repeat(8);
const XAI = "xai-" + "gH6".repeat(8);

test("every listed token shape is masked in free text", () => {
  for (const token of [HF, SK, GHP, PAT, XAI])
    assert.equal(maskTokenPatterns(`created ${token} ok`), "created [redacted] ok", token);
  assert.equal(hideSecrets(`value=${HF} and ${XAI}`), "value=[redacted] and [redacted]");
  assert.equal(maskTokenPatterns("no tokens here"), "no tokens here");
  assert.equal(maskTokenPatterns("hf_short sk-short"), "hf_short sk-short");
});

test("a token in a plain textarea or text field never reaches glance output", () => {
  class FakeTextArea {}
  const g = globalThis;
  const saved = {
    document: g.document,
    getComputedStyle: g.getComputedStyle,
    location: g.location,
    scrollY: g.scrollY,
    innerHeight: g.innerHeight,
    innerWidth: g.innerWidth,
    HTMLTextAreaElement: g.HTMLTextAreaElement,
    HTMLInputElement: g.HTMLInputElement,
    HTMLAnchorElement: g.HTMLAnchorElement,
  };
  const box = { width: 120, height: 24, bottom: 24, top: 0, right: 120, left: 0 };
  const textarea = Object.assign(new FakeTextArea(), {
    tagName: "TEXTAREA",
    value: HF,
    innerText: "",
    parentElement: null,
    closest: () => null,
    getBoundingClientRect: () => box,
    getAttribute: () => null,
    querySelector: () => null,
  });
  g.HTMLTextAreaElement = FakeTextArea;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
  g.innerHeight = 800;
  g.innerWidth = 1200;
  g.scrollY = 0;
  g.location = { href: "https://huggingface.co/settings/tokens" };
  g.getComputedStyle = () => ({ visibility: "visible", display: "block", opacity: "1" });
  g.document = {
    title: "Tokens",
    documentElement: { scrollHeight: 800 },
    querySelectorAll: (selector) => (selector.startsWith("h1") ? [] : [textarea]),
  };
  try {
    const glance = readGlance({});
    assert.equal(glance.controls.length, 1);
    assert.equal(glance.controls[0].role, "textarea");
    assert.equal(glance.controls[0].name, "[redacted]");
    assert.equal(glance.controls[0].value, "[redacted]");
    assert.ok(!JSON.stringify(glance).includes(HF), "the raw token is nowhere in the glance");
  } finally {
    Object.assign(g, saved);
  }
  assert.ok(readGlance.toString().includes("hf_[A-Za-z0-9]{15,}"), "page-side mask is inlined");
  assert.ok(browserGlanceApi.includes("__maskTokenPatterns"), "realm-side mask is wired");
  assert.ok(browserGlanceApi.includes("control.value"), "control values are masked in the realm");
});

test("step output scrubbing masks tokens nested anywhere", async () => {
  const result = await scrubSecrets({
    glance: { text: `token ${PAT}`, controls: [{ value: SK }] },
    note: XAI,
    kept: 7,
  });
  assert.equal(result.glance.text, "token [redacted]");
  assert.equal(result.glance.controls[0].value, "[redacted]");
  assert.equal(result.note, "[redacted]");
  assert.equal(result.kept, 7);
});

test("benign strings that merely start like a token are never mangled", () => {
  for (const benign of ["sk-learn", "hf_dataset", "skidoo", "gh-pages", "sk-", "hf_", "xai-"])
    assert.equal(maskTokenPatterns(benign), benign, benign);
  const sentence =
    "the sk-learn docs, an hf_dataset mirror and the gh-pages site; skidoo, sk-learn!";
  assert.equal(maskTokenPatterns(sentence), sentence);
  assert.equal(hideSecrets(sentence), sentence);
  assert.deepEqual(maskTokenPatternsInValue({ note: sentence, kept: 7 }), {
    note: sentence,
    kept: 7,
  });
  assert.deepEqual(cellResultFields({ output: sentence, value: sentence }), {
    output: sentence,
    value: sentence,
  });
});

test("a token in a plain text input and in page text never reaches glance output", () => {
  class FakeInput {}
  class FakeTextArea {}
  const g = globalThis;
  const saved = {
    document: g.document,
    getComputedStyle: g.getComputedStyle,
    location: g.location,
    scrollY: g.scrollY,
    innerHeight: g.innerHeight,
    innerWidth: g.innerWidth,
    HTMLTextAreaElement: g.HTMLTextAreaElement,
    HTMLInputElement: g.HTMLInputElement,
    HTMLAnchorElement: g.HTMLAnchorElement,
  };
  const box = { width: 120, height: 24, bottom: 24, top: 0, right: 120, left: 0 };
  const base = {
    innerText: "",
    parentElement: null,
    closest: () => null,
    getBoundingClientRect: () => box,
    getAttribute: () => null,
    querySelector: () => null,
  };
  const input = Object.assign(new FakeInput(), {
    ...base,
    tagName: "INPUT",
    type: "text",
    value: PAT,
  });
  const textarea = Object.assign(new FakeTextArea(), { ...base, tagName: "TEXTAREA", value: GHP });
  const para = Object.assign({}, base, {
    tagName: "P",
    innerText: `created ${SK} then ${XAI} ok`,
  });
  g.HTMLTextAreaElement = FakeTextArea;
  g.HTMLInputElement = FakeInput;
  g.HTMLAnchorElement = class {};
  g.innerHeight = 800;
  g.innerWidth = 1200;
  g.scrollY = 0;
  g.location = { href: "https://example.test/settings" };
  g.getComputedStyle = () => ({ visibility: "visible", display: "block", opacity: "1" });
  g.document = {
    title: "Settings",
    documentElement: { scrollHeight: 800 },
    querySelectorAll: (selector) => (selector.includes("h1") ? [para] : [input, textarea]),
  };
  try {
    const glance = readGlance({});
    assert.equal(glance.text, "created [redacted] then [redacted] ok");
    assert.deepEqual(
      glance.controls.map((control) => [control.role, control.value]),
      [
        ["input", "[redacted]"],
        ["textarea", "[redacted]"],
      ],
    );
    const whole = JSON.stringify(glance);
    for (const token of [SK, XAI, PAT, GHP])
      assert.ok(!whole.includes(token), `raw token in glance: ${token.slice(0, 6)}…`);
  } finally {
    Object.assign(g, saved);
  }
});

test("the cell result a REPL prints masks tokens in its log, value and error", () => {
  const fields = cellResultFields(
    {
      output: `log ${HF}`,
      value: { note: XAI, list: [SK, { deep: PAT }], kept: 7 },
      error: `boom ${GHP}`,
    },
    ` tail ${PAT}`,
  );
  assert.equal(fields.output, "log [redacted] tail [redacted]");
  assert.deepEqual(fields.value, {
    note: "[redacted]",
    list: ["[redacted]", { deep: "[redacted]" }],
    kept: 7,
  });
  assert.equal(fields.error, "boom [redacted]");
  assert.deepEqual(maskTokenPatternsInValue({ [SK]: "x" }), { "[redacted]": "x" });
});

test("the controlled-tab glow is a subtle purple accent, not harsh white", () => {
  assert.match(CURSOR_VARS["--graft-island-glow-line"], /139, 92, 246/);
  assert.match(CURSOR_VARS["--graft-island-glow-mid"], /139, 92, 246/);
  assert.match(CURSOR_VARS["--graft-island-glow-soft"], /139, 92, 246/);
  assert.ok(!CURSOR_VARS["--graft-island-glow-line"].includes("236"), "no bone-white glow line");
  assert.match(CURSOR_TOKEN_CSS, /rgba\(139, 92, 246/);
});
