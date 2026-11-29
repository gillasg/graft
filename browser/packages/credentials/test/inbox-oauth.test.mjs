import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AgentInbox,
  INBOX_SERVICE,
  ImapClient,
  SmtpClient,
  buildAuthUrl,
  createPkcePair,
  exchangeOAuthCode,
  extractCodeFromRedirect,
  memorySecretStore,
  parseGoogleClientJson,
  startLoopbackCallback,
  xoauth2Token,
} from "../dist/index.js";
import { startMailServer } from "./mail-server.mjs";

const ADDRESS = "agent@example.org";
const local = (port) => ({ host: "127.0.0.1", port, security: "plain" });

function tokenFetch(answer) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, body: Object.fromEntries(new URLSearchParams(init.body)) });
    const value = typeof answer === "function" ? answer(calls.at(-1)) : answer;
    return { ok: !value.error, status: value.error ? 400 : 200, json: async () => value };
  };
  return { fetcher, calls };
}

test("xoauth2Token is the SASL XOAUTH2 initial response and refuses line breaks", () => {
  const decoded = Buffer.from(xoauth2Token("a@b.com", "tok"), "base64").toString("utf8");
  assert.equal(decoded, "user=a@b.com\x01auth=Bearer tok\x01\x01");
  assert.throws(() => xoauth2Token("a@b.com", "t\r\nA1 LOGOUT"), /INVALID_ARGUMENT/);
  assert.throws(() => xoauth2Token("a\0@b.com", "t"), /INVALID_ARGUMENT/);
});

test("IMAP AUTHENTICATE XOAUTH2 succeeds, and a bad token ends cleanly without leaking", async () => {
  const server = await startMailServer({ user: ADDRESS, tokens: ["good-token"] });
  try {
    const imap = await ImapClient.connect(local(server.imapPort));
    await imap.authenticateOAuth(ADDRESS, "good-token");
    await imap.select("INBOX");
    await imap.logout();
    const bad = await ImapClient.connect(local(server.imapPort));
    const error = await bad.authenticateOAuth(ADDRESS, "secret-bad-token").catch((e) => e);
    bad.close();
    assert.match(error.message, /^IMAP_LOGIN_FAILED: /);
    assert.ok(!error.message.includes("secret-bad-token"));
    assert.ok(server.state.commands.includes('CONTINUE ""'));
    assert.ok(!server.state.commands.some((c) => c.includes("good-token")));
  } finally {
    await server.close();
  }
});

test("SMTP AUTH XOAUTH2 needs 235; a 334 challenge is answered empty and fails cleanly", async () => {
  const server = await startMailServer({ user: ADDRESS, tokens: ["good-token"] });
  try {
    const smtp = await SmtpClient.connect(local(server.smtpPort));
    await smtp.authenticateOAuth(ADDRESS, "good-token");
    await smtp.quit();
    const bad = await SmtpClient.connect(local(server.smtpPort));
    const error = await bad.authenticateOAuth(ADDRESS, "secret-bad-token").catch((e) => e);
    bad.close();
    assert.equal(error.message, "SMTP_LOGIN_FAILED: 535");
    assert.ok(server.state.commands.includes('SMTP CONTINUE ""'));
  } finally {
    await server.close();
  }
});

test("PKCE is S256 and the auth URL carries each provider's scope", () => {
  const pair = createPkcePair();
  assert.equal(pair.method, "S256");
  assert.equal(
    pair.challenge,
    createHash("sha256").update(pair.verifier).digest().toString("base64url"),
  );
  const google = new URL(
    buildAuthUrl({
      provider: "google",
      clientId: "cid",
      redirectUri: "http://127.0.0.1:1/callback",
      challenge: pair.challenge,
      state: "st",
    }),
  );
  assert.equal(google.origin, "https://accounts.google.com");
  assert.equal(google.searchParams.get("scope"), "https://mail.google.com/");
  assert.equal(google.searchParams.get("access_type"), "offline");
  assert.equal(google.searchParams.get("prompt"), "consent");
  assert.equal(google.searchParams.get("code_challenge_method"), "S256");
  const microsoft = new URL(
    buildAuthUrl({
      provider: "microsoft",
      clientId: "cid",
      redirectUri: "http://127.0.0.1:1/callback",
      challenge: pair.challenge,
      state: "st",
    }),
  );
  assert.match(microsoft.searchParams.get("scope"), /offline_access .*IMAP\.AccessAsUser\.All/);
  assert.equal(microsoft.searchParams.get("access_type"), null);
});

test("parseGoogleClientJson reads installed and web clients", () => {
  assert.deepEqual(
    parseGoogleClientJson(JSON.stringify({ installed: { client_id: "a", client_secret: "s" } })),
    { clientId: "a", clientSecret: "s" },
  );
  assert.deepEqual(parseGoogleClientJson(JSON.stringify({ web: { client_id: "w" } })), {
    clientId: "w",
  });
  assert.throws(() => parseGoogleClientJson("{}"), /INVALID_CLIENT_FILE/);
  assert.throws(() => parseGoogleClientJson("nope"), /INVALID_CLIENT_FILE/);
});

test("extractCodeFromRedirect takes a full redirect URL or a bare code, and checks state", () => {
  assert.equal(
    extractCodeFromRedirect("http://127.0.0.1:5555/callback?code=abc&state=xyz", "xyz"),
    "abc",
  );
  assert.equal(extractCodeFromRedirect("  4/0Abc-123  ", "xyz"), "4/0Abc-123");
  assert.throws(
    () => extractCodeFromRedirect("http://127.0.0.1/callback?code=abc&state=evil", "xyz"),
    /OAUTH_STATE_MISMATCH/,
  );
  assert.throws(
    () => extractCodeFromRedirect("http://127.0.0.1/callback?error=access_denied", "xyz"),
    /OAUTH_DENIED/,
  );
});

test("the loopback callback ignores a wrong state and returns the right code", async () => {
  const callback = await startLoopbackCallback("good-state");
  try {
    assert.match(callback.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const wrong = await fetch(`${callback.redirectUri}?code=evil&state=bad`);
    assert.equal(wrong.status, 400);
    const right = await fetch(`${callback.redirectUri}?code=the-code&state=good-state`);
    assert.equal(right.status, 200);
    assert.match(await right.text(), /Signed in/);
    assert.equal(await callback.waitForCode(2000), "the-code");
  } finally {
    callback.close();
  }
});

test("exchangeOAuthCode posts the PKCE verifier and client secret, and hides failures", async () => {
  const { fetcher, calls } = tokenFetch({
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3599,
  });
  const tokens = await exchangeOAuthCode({
    provider: "google",
    client: { clientId: "cid", clientSecret: "shh" },
    code: "code",
    verifier: "ver",
    redirectUri: "http://127.0.0.1:1/callback",
    fetch: fetcher,
  });
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/token");
  assert.deepEqual(calls[0].body, {
    grant_type: "authorization_code",
    code: "code",
    code_verifier: "ver",
    redirect_uri: "http://127.0.0.1:1/callback",
    client_id: "cid",
    client_secret: "shh",
  });
  assert.equal(tokens.accessToken, "at");
  assert.ok(tokens.expiresAt > Date.now() + 3_500_000);
  const failing = tokenFetch({ error: "invalid_grant" });
  const error = await exchangeOAuthCode({
    provider: "microsoft",
    client: { clientId: "cid", clientSecret: "shh" },
    code: "code",
    verifier: "ver",
    redirectUri: "x",
    fetch: failing.fetcher,
  }).catch((e) => e);
  assert.equal(error.message, "OAUTH_TOKEN_FAILED: invalid_grant");
});

async function oauthInbox(tokens, fetcher) {
  const server = await startMailServer({ user: ADDRESS, tokens });
  const directory = await mkdtemp(join(tmpdir(), "agent-inbox-oauth-"));
  const store = memorySecretStore();
  const inbox = new AgentInbox(directory, store, { fetch: fetcher });
  return { server, directory, store, inbox };
}

const connectWith = (setup, expiresAt, tier = "read_draft") =>
  setup.inbox.connectOAuth({
    address: ADDRESS,
    preset: "custom",
    provider: "google",
    clientId: "cid",
    clientSecret: "client-shh",
    tokens: { accessToken: "old-token", refreshToken: "refresh-1", expiresAt },
    imap: local(setup.server.imapPort),
    smtp: local(setup.server.smtpPort),
    tier,
  });

test("connectOAuth seals the tokens in the keychain and keeps only the client ID on disk", async () => {
  const setup = await oauthInbox(["old-token"]);
  try {
    const record = await connectWith(setup, Date.now() + 3_600_000, "full");
    assert.deepEqual(record.auth, { type: "oauth", provider: "google", clientId: "cid" });
    const index = await readFile(join(setup.directory, "agent-inbox.json"), "utf8");
    for (const secret of ["old-token", "refresh-1", "client-shh"])
      assert.ok(!index.includes(secret) && !JSON.stringify(record).includes(secret));
    const sealed = JSON.parse(await setup.store.get({ service: INBOX_SERVICE, account: ADDRESS }));
    assert.equal(sealed.kind, "oauth");
    assert.equal(sealed.clientSecret, "client-shh");
    assert.equal((await setup.inbox.listMessages({})).length, 0);
  } finally {
    await setup.server.close();
  }
});

test("an expiring token is refreshed, re-sealed (refresh token kept) and used", async () => {
  const { fetcher, calls } = tokenFetch({ access_token: "new-token", expires_in: 3600 });
  const setup = await oauthInbox(["old-token", "new-token"], fetcher);
  try {
    await connectWith(setup, Date.now() + 3_600_000);
    // Make the stored token about to expire.
    const item = { service: INBOX_SERVICE, account: ADDRESS };
    const sealed = JSON.parse(await setup.store.get(item));
    await setup.store.set(item, JSON.stringify({ ...sealed, expiresAt: Date.now() + 30_000 }));
    setup.server.state.tokens.splice(0, 1);
    await setup.inbox.listMessages({});
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, {
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "cid",
      client_secret: "client-shh",
    });
    const resealed = JSON.parse(await setup.store.get(item));
    assert.equal(resealed.accessToken, "new-token");
    assert.equal(resealed.refreshToken, "refresh-1");
    assert.ok(resealed.expiresAt > Date.now() + 3_000_000);
    // Fresh now: no second refresh.
    await setup.inbox.listMessages({});
    assert.equal(calls.length, 1);
  } finally {
    await setup.server.close();
  }
});

test("a failed refresh names the problem without any token", async () => {
  const { fetcher } = tokenFetch({ error: "invalid_grant" });
  const setup = await oauthInbox(["old-token"], fetcher);
  try {
    await connectWith(setup, Date.now() + 3_600_000);
    const item = { service: INBOX_SERVICE, account: ADDRESS };
    const sealed = JSON.parse(await setup.store.get(item));
    await setup.store.set(item, JSON.stringify({ ...sealed, expiresAt: 0 }));
    const checked = await setup.inbox.test(ADDRESS);
    assert.equal(checked.lastCheck.ok, false);
    assert.match(checked.lastCheck.detail, /OAUTH_TOKEN_FAILED: invalid_grant/);
    assert.ok(!/refresh-1|old-token|client-shh/.test(checked.lastCheck.detail));
  } finally {
    await setup.server.close();
  }
});
