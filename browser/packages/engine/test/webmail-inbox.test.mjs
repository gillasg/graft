import assert from "node:assert/strict";
import test from "node:test";
import {
  brandOf,
  codeIn,
  messagesFromFeed,
  pickFinding,
  providerOfTab,
  scanWebmail,
  verifyLinkIn,
} from "../dist/native-browser-webmail.js";

const feed = (entries) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;

const entry = (title, summary, issued) =>
  `<entry><title>${title}</title><summary>${summary}</summary><issued>${issued}</issued></entry>`;

test("a site's brand is its own name, not its public suffix", () => {
  assert.equal(brandOf("github.com"), "github");
  assert.equal(brandOf("www.notion.so"), "notion");
  assert.equal(brandOf("accounts.google.com"), "google");
  assert.equal(brandOf("shop.example.co.uk"), "example");
});

test("a feed yields one message per entry, newest first", () => {
  const messages = messagesFromFeed(
    feed([
      entry("Older", "Your GitHub code is 111111", "2026-01-01T00:00:00Z"),
      entry("Newer", "Your GitHub code is 222222", "2026-01-02T00:00:00Z"),
    ]),
    1_000,
  );
  assert.equal(messages.length, 2);
  assert.equal(messages[0].issued > messages[1].issued, true);
  assert.match(messages[0].text, /222222/);
});

test("a tab is read only for a webmail provider, with its own account", () => {
  assert.deepEqual(providerOfTab("https://mail.google.com/mail/u/2/#inbox"), {
    provider: "gmail",
    account: "u2",
  });
  assert.deepEqual(providerOfTab("https://outlook.office.com/mail/"), { provider: "outlook" });
  assert.deepEqual(providerOfTab("https://mail.proton.me/u/0/inbox"), { provider: "proton" });
  assert.equal(providerOfTab("https://example.com/mail"), undefined);
});

test("a verification link is taken only from the site's own domain", () => {
  const text = "Confirm: https://evil.example/verify/abc and https://github.com/verify/xyz";
  assert.equal(verifyLinkIn(text, "github.com"), "https://github.com/verify/xyz");
  assert.equal(verifyLinkIn("https://github.com/settings/profile", "github.com"), undefined);
});

test("a fresh message about the site beats an older one that does not", () => {
  const finding = pickFinding(
    [
      {
        provider: "gmail",
        account: "u0",
        messages: [{ text: "Someone logged in nearby", issued: 5_000 }],
      },
      {
        provider: "outlook",
        messages: [{ text: "Your GitHub verification code is 482913", issued: 4_000 }],
      },
    ],
    { site: "github.com", since: 0 },
  );
  assert.equal(finding?.code, "482913");
  assert.equal(finding?.provider, "outlook");
});

test("a preview already on screen is never read as the new code", () => {
  const old = {
    provider: "gmail",
    account: "u0",
    messages: [{ text: "Older code 111111", issued: 5 }],
  };
  const seen = new Set(["gmail|u0|Older code 111111"]);
  assert.equal(pickFinding([old], { site: "github.com", since: 0, before: seen }), undefined);
});

test("scanning answers found, timeout, or no-session, and never opens a tab", async () => {
  const found = await scanWebmail(
    {
      now: () => 1_000,
      sleep: async () => {},
      fetchText: async (url) =>
        url.includes("/u/0/")
          ? feed([entry("GitHub", "Your GitHub code is 909090", "2026-01-01T00:00:00Z")])
          : undefined,
      gmailAccounts: async () => [0],
      openTabs: async () => [],
      readPreviewLines: async () => [],
    },
    { site: "github.com", waitMs: 0, pollMs: 1 },
  );
  assert.equal(found.status, "found");
  assert.equal(found.finding?.code, "909090");
  assert.deepEqual(found.sources, [{ provider: "gmail", account: "u0", messages: 1 }]);

  const timeout = await scanWebmail(
    {
      now: () => 1_000,
      sleep: async () => {},
      fetchText: async () => feed([entry("Receipt", "Your order shipped", "2026-01-01T00:00:00Z")]),
      gmailAccounts: async () => [0],
      openTabs: async () => [],
      readPreviewLines: async () => [],
    },
    { site: "github.com", waitMs: 0, pollMs: 1 },
  );
  assert.equal(timeout.status, "timeout");
  assert.equal(timeout.finding, undefined);

  const none = await scanWebmail(
    {
      now: () => 1_000,
      sleep: async () => {},
      fetchText: async () => undefined,
      gmailAccounts: async () => [0],
      openTabs: async () => [],
      readPreviewLines: async () => [],
    },
    { site: "github.com", waitMs: 0, pollMs: 1 },
  );
  assert.equal(none.status, "no-session");
  assert.deepEqual(none.sources, []);
});

test("an already-open Outlook tab is read without being focused", async () => {
  const read = [];
  const scan = await scanWebmail(
    {
      now: () => 1_000,
      sleep: async () => {},
      fetchText: async () => undefined,
      gmailAccounts: async () => [],
      openTabs: async () => [
        { id: 7, url: "https://outlook.office.com/mail/" },
        { id: 8, url: "https://example.com/" },
      ],
      readPreviewLines: async (tabId) => {
        read.push(tabId);
        return ["Your GitHub verification code is 331122"];
      },
    },
    { site: "github.com", waitMs: 0, pollMs: 1 },
  );
  assert.deepEqual(read, [7]);
  assert.equal(scan.status, "found");
  assert.equal(scan.finding?.code, "331122");
  assert.equal(scan.finding?.provider, "outlook");
});

test("a payment approval is never taken for a sign-in code", () => {
  assert.equal(codeIn("OTP 553311 for a transaction of Rs. 4,999"), undefined);
  assert.equal(codeIn("Use 7731 as your login code"), "7731");
});

test("a signed-out Gmail slot is probed once, not on every poll", async () => {
  const reads = new Map();
  let ticks = 0;
  const scan = await scanWebmail(
    {
      now: () => (ticks++ < 2 ? 0 : 1_000),
      sleep: async () => {},
      fetchText: async (url) => {
        const slot = url.match(/\/u\/(\d+)\//)?.[1] ?? "";
        reads.set(slot, (reads.get(slot) ?? 0) + 1);
        return slot === "0"
          ? feed([entry("Receipt", "Your order shipped", "2026-01-01T00:00:00Z")])
          : undefined;
      },
      openTabs: async () => [],
      readPreviewLines: async () => [],
    },
    { site: "github.com", waitMs: 100, pollMs: 1 },
  );
  assert.equal(scan.status, "timeout");
  assert.equal(reads.get("0"), 2, "a signed-in slot (even an empty feed) keeps being read");
  assert.equal(reads.get("1"), 1, "a signed-out slot is not asked for again");
  assert.equal(reads.get("2"), 1);
});

test("a scan stops at once when another reader already answered", async () => {
  let reads = 0;
  const scan = await scanWebmail(
    {
      now: () => 1_000,
      sleep: async () => {},
      stopped: () => true,
      fetchText: async () => ((reads += 1), feed([])),
      openTabs: async () => [],
      readPreviewLines: async () => [],
    },
    { site: "github.com", waitMs: 60_000, pollMs: 1 },
  );
  assert.equal(reads, 0);
  assert.equal(scan.status, "timeout");
});
