import assert from "node:assert/strict";
import test from "node:test";
import { inspect, format } from "node:util";
import { checkFillTarget, isProtectedHandle, ProtectedAnswers } from "../dist/protected-answers.js";

const SECRET = "hunter2-s3cret";
const target = { origin: "https://bank.example", field: "#password" };
const ask = (type, extra = {}) => ({ id: "q1", type, prompt: "Your password?", ...extra });

test("a secret answer comes back as a handle that never prints its value", () => {
  const answers = new ProtectedAnswers();
  const handle = answers.answer(ask("secret"), SECRET, target);
  assert.ok(isProtectedHandle(handle));
  const shown = [
    String(handle),
    `${handle}`,
    JSON.stringify({ handle }),
    JSON.stringify([handle]),
    inspect(handle),
    format("%s %o %j", handle, handle, handle),
    Object.values(handle).join(" "),
    Object.keys(handle).join(" "),
  ];
  for (const text of shown) assert.equal(text.includes(SECRET), false, text);
  assert.match(String(handle), /^graft-protected:/);
});

test("a secret is released once, whole, at the page and field it was asked for", () => {
  const answers = new ProtectedAnswers();
  const handle = answers.answer(ask("code"), SECRET, target);
  assert.equal(
    answers.consume(handle, { ...target, origin: "https://bank.example/verify" }),
    SECRET,
  );
  assert.throws(() => answers.consume(handle, target), /already used/);
  assert.equal(answers.pending, 0);
});

test("a secret is refused on a navigated page or a different field, and then gone", () => {
  const answers = new ProtectedAnswers();
  const moved = answers.answer(ask("secret"), SECRET, target);
  assert.throws(
    () => answers.consume(moved, { origin: "https://evil.example", field: "#password" }),
    (error) => error.code === "fill_target_mismatch" && !error.message.includes(SECRET),
  );
  assert.throws(() => answers.consume(moved, target), /already used/);
  const hijacked = answers.answer(ask("secret"), SECRET, target);
  assert.throws(() => answers.consume(hijacked, { ...target, field: "#search" }), /focused field/);
});

test("secrets, codes and logins are never reused across asks", () => {
  const answers = new ProtectedAnswers();
  for (const type of ["secret", "code", "login"]) {
    answers.answer(ask(type), SECRET, target);
    assert.equal(answers.reuse(ask(type)), undefined);
  }
  const first = answers.answer(ask("secret"), SECRET, target);
  const second = answers.answer(ask("secret"), SECRET, target);
  assert.notEqual(first.id, second.id);
});

test("plain answers are reused only when id, type, prompt and options all match", () => {
  const answers = new ProtectedAnswers();
  const choice = ask("choice", { prompt: "Which account?", options: ["A", "B"] });
  answers.answer(choice, "B");
  assert.equal(answers.reuse({ ...choice }), "B");
  assert.equal(answers.reuse({ ...choice, options: ["A", "B", "C"] }), undefined);
  assert.equal(answers.reuse({ ...choice, prompt: "Which card?" }), undefined);
  assert.equal(answers.reuse({ ...choice, type: "text" }), undefined);
  assert.equal(answers.reuse({ ...choice, id: "q2" }), undefined);
  answers.answer(ask("confirm"), true);
  assert.equal(answers.reuse(ask("confirm")), true);
});

test("a protected answer needs a fill target, and clear drops everything held", () => {
  const answers = new ProtectedAnswers();
  assert.throws(() => answers.answer(ask("secret"), SECRET), /page and field/);
  const handle = answers.answer(ask("secret"), SECRET, target);
  answers.clear();
  assert.throws(() => answers.consume(handle, target), /already used/);
  assert.throws(() => answers.consume(String(handle), target), /not a protected/);
});

test("checkFillTarget compares origins, not full URLs", () => {
  assert.doesNotThrow(() =>
    checkFillTarget(
      { origin: "https://a.example/login", field: "f" },
      { origin: "https://a.example/next", field: "f" },
    ),
  );
  assert.throws(() =>
    checkFillTarget(
      { origin: "https://a.example", field: "f" },
      { origin: "http://a.example", field: "f" },
    ),
  );
});
