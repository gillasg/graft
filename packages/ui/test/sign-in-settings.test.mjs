import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordManagerSettings } from "../dist/password-manager-settings.js";
import {
  accountLine,
  keychainLine,
  parseSenders,
  tierLabel,
  TIERS,
} from "../dist/sign-in-types.js";

const state = (overrides = {}) => ({
  kind: "settings.sign-in",
  keychain: { available: true, backend: "macOS Keychain" },
  accounts: [
    {
      profile: "default",
      host: "github.com",
      username: "bot@x.dev",
      source: "agent",
      hasTotp: true,
      updatedAt: "",
    },
    {
      profile: "work",
      host: "linear.app",
      username: "me@corp.com",
      source: "granted",
      hasTotp: false,
      updatedAt: "",
    },
  ],
  inboxes: [
    {
      address: "agent@gmail.com",
      preset: "gmail",
      tier: "read_draft",
      allow: ["corp.com"],
      block: [],
      imapHost: "imap.gmail.com",
      smtpHost: "smtp.gmail.com",
      lastCheck: { ok: true, at: "2026-11-28T00:00:00.000Z" },
    },
  ],
  ...overrides,
});
const render = (value) =>
  renderToStaticMarkup(
    createElement(PasswordManagerSettings, {
      state: value,
      loading: false,
      onChange: () => undefined,
    }),
  );

test("Agent Accounts lists accounts with who made them and the keychain status", () => {
  const html = render(state());
  assert.match(html, /Agent Accounts/);
  assert.match(html, /macOS Keychain/);
  assert.match(html, /github\.com · bot@x\.dev/);
  assert.match(html, /Agent-created · Two-factor/);
  assert.match(html, /User-granted · work profile/);
  assert.match(html, /Revoke/);
  assert.match(html, /\+ Grant account/);
  assert.match(html, /personal password manager is never connected/);
});

test("Agent Inbox shows the three permissions with the current one chosen", () => {
  const html = render(state());
  assert.match(html, /\+ Connect inbox/);
  assert.match(html, /agent@gmail\.com/);
  for (const label of ["OTP &amp; verification", "Read &amp; draft", "Full permissions"])
    assert.ok(html.includes(label), label);
  assert.equal((html.match(/type="radio"[^>]*checked=""/g) ?? []).length, 1);
  assert.match(html, /Only these senders/);
  assert.match(html, /Disconnect/);
});

test("the page stays calm: no raw commands, no emoji, no secrets, no purple", () => {
  const html = render(state());
  assert.doesNotMatch(html, /graft signin|graft inbox|<code>/);
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
  assert.doesNotMatch(html, /Bitwarden|Proton/);
  assert.doesNotMatch(html, /purple|#[0-9a-f]{6}/i);
  // Amber appears only on a go-ahead control, which is not shown until Full permissions is picked.
  assert.doesNotMatch(html, /ink-amber-glass/);
});

test("with no keychain nothing can be granted or connected, and sign-ins go to the user", () => {
  const html = render(
    state({ keychain: { available: false, backend: "Secret Service" }, accounts: [], inboxes: [] }),
  );
  assert.match(html, /Not available/);
  assert.match(html, /hands every sign-in to you/);
  assert.doesNotMatch(html, /\+ Grant account|\+ Connect inbox/);
  assert.match(html, /Needs the system keychain/);
});

test("a change's error is shown in plain words", () => {
  assert.match(
    render(state({ error: "The mail server refused that address and App Password." })),
    /role="alert"/,
  );
  assert.match(render(null), /Checking…/);
});

test("labels and parsing", () => {
  assert.deepEqual(
    TIERS.map((item) => item.tier),
    ["otp_verification", "read_draft", "full"],
  );
  assert.equal(tierLabel("full"), "Full permissions");
  assert.deepEqual(parseSenders("a@b.com, c.com\nd.io"), ["a@b.com", "c.com", "d.io"]);
  assert.equal(keychainLine(state()).tone, "ok");
  assert.equal(accountLine(state().accounts[0]).label, "github.com · bot@x.dev");
});
