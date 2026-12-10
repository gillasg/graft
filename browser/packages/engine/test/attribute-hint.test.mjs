import assert from "node:assert/strict";
import test from "node:test";
import { collectSimilarControls, missMessage } from "../dist/attribute-hint.js";

const firstName = {
  tag: "input",
  role: "textbox",
  placeholder: "",
  label: "First name",
  text: "",
};

test("a placeholder miss names the input's aria-label", () => {
  const message = missMessage({ by: "placeholder", value: "First name" }, [firstName]);
  assert.equal(
    message,
    'no placeholder "First name"; an input has aria-label "First name": use getByLabel("First name")',
  );
});

test("a css placeholder selector miss names the same alternative", () => {
  const message = missMessage({ by: "css", value: "input[placeholder='First name']" }, [firstName]);
  assert.match(message, /^no placeholder "First name"/);
  assert.match(message, /use getByLabel\("First name"\)/);
});

test("similar visible controls: nearest first, hidden excluded, at most five", () => {
  const fake = (tag, name, visible = true, attrs = {}) => ({
    tagName: tag.toUpperCase(),
    innerText: name,
    textContent: name,
    shadowRoot: null,
    getAttribute: (key) => attrs[key] ?? null,
    getBoundingClientRect: () => (visible ? { width: 80, height: 24 } : { width: 0, height: 0 }),
    checkVisibility: () => visible,
  });
  const elements = [
    fake("button", "Save later"),
    fake("button", "Cancel"),
    fake("input", "Save draft", false),
    fake("button", "Save changes"),
    fake("a", "Saved items"),
    fake("button", "Save"),
    fake("button", "Save all changes now"),
    fake("button", "Save as draft"),
  ];
  globalThis.document = { querySelectorAll: () => elements };
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible" });
  try {
    const similar = collectSimilarControls("Save changes");
    assert.ok(similar.length <= 5);
    assert.equal(similar[0].name, "Save changes");
    assert.equal(similar[0].role, "button");
    assert.ok(similar.every((item) => item.name !== "Save draft"));
    assert.ok(similar.some((item) => item.name === "Save later"));
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
  }
  assert.deepEqual(collectSimilarControls(""), []);
});

test("a label miss points at the placeholder the field does have", () => {
  const message = missMessage({ by: "label", value: "Email" }, [
    { tag: "input", role: "textbox", placeholder: "Email", label: "", text: "" },
  ]);
  assert.equal(
    message,
    'no label "Email"; an input has placeholder "Email": use getByPlaceholder("Email")',
  );
});
