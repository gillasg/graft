import assert from "node:assert/strict";
import test from "node:test";

globalThis.chrome = {
  debugger: { onEvent: { addListener() {} }, onDetach: { addListener() {} } },
  tabs: { onRemoved: { addListener() {} } },
  runtime: { onInstalled: { addListener() {} } },
};
const { changePasswordOnPage } = await import("../dist/native-browser-change-password.js");

function fakeDeps({
  changeUrl = "https://shop.test/pw",
  marked,
  outcome = "accepted",
  begin,
} = {}) {
  const asks = [];
  const typed = [];
  const deps = {
    ask: async (request) => {
      asks.push(request);
      if (request.credential === "change-password-url") return { url: changeUrl };
      if (request.credential === "rotation-begin")
        return begin ?? { started: true, username: "maya", oldPassword: "old", newPassword: "new" };
      return { finished: true, state: request.ok ? "confirmed" : "rolled-back" };
    },
    tabUrl: async () => "https://shop.test/account",
    navigate: async (_tab, url) => void asks.push({ navigated: url }),
    run: async () => marked ?? { current: true, fresh: 2, rules: "minlength: 12;" },
    type: async (_tab, field, value) => (typed.push([field, value]), true),
    submit: async () => true,
    outcome: async () => outcome,
  };
  return { deps, asks, typed };
}

test("a confirmed change types old and new into the form and saves the new password", async () => {
  const { deps, asks, typed } = fakeDeps();
  const result = await changePasswordOnPage(1, {}, deps);
  assert.deepEqual(result, { changed: true, site: "shop.test", state: "confirmed" });
  assert.deepEqual(typed, [
    ["oldpw", "old"],
    ["newpw0", "new"],
    ["newpw1", "new"],
  ]);
  assert.deepEqual(asks[1], { navigated: "https://shop.test/pw" });
  assert.equal(asks[2].passwordRules, "minlength: 12;");
  assert.deepEqual(asks.at(-1), {
    credential: "rotation-finish",
    url: "https://shop.test/account",
    ok: true,
  });
});

test("a refused or unclear change rolls back and keeps the old password", async () => {
  for (const [outcome, reason] of [
    ["refused", "REFUSED"],
    ["unclear", "UNCLEAR"],
  ]) {
    const { deps, asks } = fakeDeps({ outcome });
    const result = await changePasswordOnPage(1, {}, deps);
    assert.deepEqual(result, { changed: false, site: "shop.test", state: "rolled-back", reason });
    assert.equal(asks.at(-1).ok, false);
  }
});

test("no change page, no form, or no saved login: nothing is typed", async () => {
  const none = fakeDeps({ changeUrl: null });
  assert.equal((await changePasswordOnPage(1, {}, none.deps)).reason, "NO_CHANGE_PAGE");
  const noForm = fakeDeps({ marked: { current: false, fresh: 0, rules: "" } });
  assert.equal((await changePasswordOnPage(1, {}, noForm.deps)).reason, "NO_PASSWORD_FIELD");
  const noLogin = fakeDeps({ begin: { started: false, error: "NO_SAVED_LOGIN" } });
  assert.equal((await changePasswordOnPage(1, {}, noLogin.deps)).reason, "NO_SAVED_LOGIN");
  for (const run of [none, noForm, noLogin]) assert.deepEqual(run.typed, []);
});
