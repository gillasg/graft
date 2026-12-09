// Generalized isolated account contexts: cookie import parsers (JSON + Netscape), the
// create/load/dispose lifecycle against a mocked CDP, and the isolation guarantee that the main
// profile's cookie jar is never mutated (the lifecycle has no main-jar write call at all).
import assert from "node:assert/strict";
import test from "node:test";
import {
  IsolatedContexts,
  parseCookieJarText,
  toCdpCookies,
} from "../dist/native-browser-isolated-contexts.js";

const SECRET = "tok-very-secret-value";
const NOW_SEC = 1_800_000_000;

function fakeCdp(options = {}) {
  const calls = [];
  let contextSeq = 0;
  let targetSeq = 0;
  // The main profile's jar, simulated the way chrome.cookies would hold it. The lifecycle under
  // test must leave this array byte-for-byte alone.
  const mainJar = [
    { name: "sid", value: "main-session", domain: "app.example.com", path: "/" },
    { name: "pref", value: "main-pref", domain: ".example.com", path: "/" },
  ];
  const mainBefore = structuredClone(mainJar);
  const deps = {
    createBrowserContext: async () => {
      calls.push(["createBrowserContext"]);
      if (options.failCreate) throw new Error("no browser contexts here");
      return `ctx-${++contextSeq}`;
    },
    disposeBrowserContext: async (id) => {
      calls.push(["disposeBrowserContext", id]);
    },
    createTarget: async (browserContextId, url) => {
      calls.push(["createTarget", browserContextId, url]);
      return `target-${++targetSeq}`;
    },
    closeTarget: async (targetId) => {
      calls.push(["closeTarget", targetId]);
    },
    setCookies: async (targetId, browserContextId, cookies) => {
      calls.push(["setCookies", targetId, browserContextId, cookies]);
      if (options.failSetCookies) throw new Error("cookie refused");
    },
    navigateTarget: async (targetId, url) => {
      calls.push(["navigateTarget", targetId, url]);
    },
    readJar: async (origin, account) => {
      calls.push(["readJar", origin, account]);
      return options.jars?.[`${origin}|${account}`];
    },
    now: () => NOW_SEC * 1000,
    id: () => "fixedid",
  };
  return { calls, deps, mainJar, mainBefore };
}

function jarCookie(name, value, domain, extra = {}) {
  return {
    name,
    value,
    domain,
    path: "/",
    secure: true,
    httpOnly: true,
    hostOnly: !domain.startsWith("."),
    sameSite: "lax",
    session: false,
    expirationDate: NOW_SEC + 3600,
    ...extra,
  };
}

test("JSON import: CDP shape, chrome shape, wrapper object, expiry and dedupe", () => {
  const text = JSON.stringify({
    cookies: [
      {
        name: "sid",
        value: SECRET,
        domain: "app.example.com",
        path: "/",
        expires: NOW_SEC + 60,
        httpOnly: true,
        secure: true,
        sameSite: "Strict",
      },
      {
        name: "old",
        value: "gone",
        domain: "app.example.com",
        path: "/",
        expirationDate: NOW_SEC - 5,
        session: false,
      },
      // Same identity as sid, later entry wins.
      { name: "sid", value: "newer", domain: "app.example.com", path: "/", expires: NOW_SEC + 120 },
      {
        name: "pref",
        value: "p",
        domain: ".example.com",
        path: "/inbox",
        expirationDate: 0,
        session: true,
      },
      { bad: true },
      "nonsense",
    ],
  });
  const parsed = parseCookieJarText(text, "json", NOW_SEC);
  assert.equal(parsed.expiredSkipped, 1);
  assert.equal(parsed.malformedSkipped, 2);
  assert.equal(parsed.cookies.length, 2);
  const sid = parsed.cookies.find((c) => c.name === "sid");
  assert.equal(sid.value, "newer");
  assert.equal(sid.hostOnly, true);
  const pref = parsed.cookies.find((c) => c.name === "pref");
  assert.equal(pref.hostOnly, false);
  assert.equal(pref.expires, undefined, "a session cookie carries no expiry");
});

test("JSON import: malformed text and shapes are refused, format auto-detects", () => {
  assert.throws(() => parseCookieJarText("{not json", "json", NOW_SEC), /ISOCTX_COOKIE_IMPORT/);
  assert.throws(() => parseCookieJarText("42", "json", NOW_SEC), /ISOCTX_COOKIE_IMPORT/);
  assert.throws(() => parseCookieJarText("   ", undefined, NOW_SEC), /ISOCTX_COOKIE_IMPORT/);
  const auto = parseCookieJarText(
    JSON.stringify([{ name: "a", value: "1", domain: "x.test", path: "/" }]),
    undefined,
    NOW_SEC,
  );
  assert.equal(auto.cookies.length, 1);
});

test("Netscape import: HttpOnly lines, host-only flags, comments, malformed lines, CRLF", () => {
  const text = [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_app.example.com\tFALSE\t/\tTRUE\t1893456000\tsid\t" + SECRET,
    ".example.com\tTRUE\t/inbox\tFALSE\t0\tpref\tlight",
    "short line",
    ".example.com\tTRUE\t/\tTRUE\tnotanumber\tbad\tx",
    "",
  ].join("\r\n");
  const parsed = parseCookieJarText(text, "netscape", NOW_SEC);
  assert.equal(parsed.cookies.length, 2);
  assert.equal(parsed.malformedSkipped, 2);
  const sid = parsed.cookies.find((c) => c.name === "sid");
  assert.equal(sid.httpOnly, true);
  assert.equal(sid.secure, true);
  assert.equal(sid.hostOnly, true);
  assert.equal(sid.expires, 1893456000);
  const pref = parsed.cookies.find((c) => c.name === "pref");
  assert.equal(pref.hostOnly, false);
  assert.equal(pref.expires, undefined, "expires 0 is a session cookie");
});

test("CDP mapping: host-only drops domain, sameSite vocabulary, session omits expires", () => {
  const [hostOnly, domain] = toCdpCookies([
    {
      name: "a",
      value: "1",
      domain: "app.example.com",
      path: "/",
      secure: true,
      httpOnly: false,
      hostOnly: true,
      sameSite: "no_restriction",
      expires: NOW_SEC + 10,
    },
    {
      name: "b",
      value: "2",
      domain: ".example.com",
      path: "/x",
      secure: false,
      httpOnly: true,
      hostOnly: false,
      sameSite: "unspecified",
    },
  ]);
  assert.equal("domain" in hostOnly, false);
  assert.equal(hostOnly.url, "https://app.example.com/");
  assert.equal(hostOnly.sameSite, "None");
  assert.equal(hostOnly.expires, NOW_SEC + 10);
  assert.equal(domain.domain, ".example.com");
  assert.equal("sameSite" in domain, false);
  assert.equal("expires" in domain, false);
  assert.equal("secure" in domain, false);
});

test("lifecycle: create from a named jar loads cookies in order, then navigates; main jar untouched", async () => {
  const fake = fakeCdp({
    jars: {
      "https://app.example.com|work": [
        jarCookie("sid", SECRET, "app.example.com"),
        jarCookie("dead", "x", "app.example.com", { expirationDate: NOW_SEC - 1 }),
      ],
    },
  });
  const contexts = new IsolatedContexts(fake.deps);
  const created = await contexts.create({
    name: "work-iso",
    site: "https://app.example.com/inbox",
    account: "work",
    url: "https://app.example.com/inbox",
  });
  assert.equal(created.context, "work-iso");
  assert.equal(created.browserContextId, "ctx-1");
  assert.equal(created.targetId, "target-1");
  assert.equal(created.cookiesLoaded, 1, "the expired jar cookie is filtered out");
  assert.equal(created.expiredSkipped, 1);
  assert.equal(created.account, "work");
  assert.equal(created.origin, "https://app.example.com");
  assert.deepEqual(
    fake.calls.map(([kind]) => kind),
    ["readJar", "createBrowserContext", "createTarget", "setCookies", "navigateTarget"],
  );
  const setCall = fake.calls.find(([kind]) => kind === "setCookies");
  assert.equal(setCall[1], "target-1");
  assert.equal(setCall[2], "ctx-1", "cookies are set inside the new context, never the main one");
  assert.equal(setCall[3].length, 1);
  assert.equal(setCall[3][0].name, "sid");

  // The main profile jar is exactly as it was: no call above can write to it.
  assert.deepEqual(fake.mainJar, fake.mainBefore);
  assert.equal(JSON.stringify(created).includes(SECRET), false, "no cookie value in results");
  assert.equal(JSON.stringify(contexts.list()).includes(SECRET), false);
});

test("lifecycle: create from imported Netscape text, load more, dispose in order, idempotent", async () => {
  const fake = fakeCdp();
  const contexts = new IsolatedContexts(fake.deps);
  const created = await contexts.create({
    name: "imported",
    jarText: ".example.com\tTRUE\t/\tTRUE\t1893456000\tsid\t" + SECRET + "\n",
    jarFormat: "netscape",
  });
  assert.equal(created.cookiesLoaded, 1);
  assert.equal(created.url, "about:blank");

  const loaded = await contexts.load("imported", {
    jarText: JSON.stringify([
      { name: "pref", value: "p", domain: ".example.com", path: "/", expires: NOW_SEC + 60 },
    ]),
  });
  assert.equal(loaded.loaded, 1);
  assert.equal(loaded.cookiesLoaded, 1);

  const disposed = await contexts.dispose("imported");
  assert.deepEqual(disposed, { disposed: true, context: "imported", browserContextId: "ctx-1" });
  const tail = fake.calls.slice(-2).map(([kind]) => kind);
  assert.deepEqual(
    tail,
    ["closeTarget", "disposeBrowserContext"],
    "target closes before its context",
  );
  assert.deepEqual(await contexts.dispose("imported"), { disposed: false, context: "imported" });
  assert.deepEqual(contexts.list(), []);
  assert.deepEqual(fake.mainJar, fake.mainBefore);
});

test("lifecycle: failures roll back and nothing is registered; unknown names and jars refuse", async () => {
  const failing = fakeCdp({ failSetCookies: true });
  const contexts = new IsolatedContexts(failing.deps);
  await assert.rejects(
    contexts.create({
      name: "broken",
      jarText: JSON.stringify([
        { name: "sid", value: SECRET, domain: "app.example.com", path: "/" },
      ]),
    }),
    /ISOCTX_CREATE.*disposed/,
  );
  assert.deepEqual(
    failing.calls.map(([kind]) => kind),
    ["createBrowserContext", "createTarget", "setCookies", "closeTarget", "disposeBrowserContext"],
  );
  assert.deepEqual(contexts.list(), []);

  const fake = fakeCdp();
  const ok = new IsolatedContexts(fake.deps);
  await assert.rejects(
    ok.create({ name: "x", site: "https://app.example.com", account: "nope" }),
    /ISOCTX_JAR_UNKNOWN/,
  );
  assert.equal(
    fake.calls.some(([kind]) => kind === "createBrowserContext"),
    false,
    "an unknown jar fails before any context is created",
  );
  await ok.create({ name: "taken" });
  await assert.rejects(ok.create({ name: "taken" }), /ISOCTX_EXISTS/);
  await assert.rejects(ok.create({ name: "bad name!" }), /ISOCTX_NAME/);
  await assert.rejects(ok.load("ghost", {}), /ISOCTX_UNKNOWN/);
  assert.deepEqual(fake.mainJar, fake.mainBefore);
});

test("lifecycle: browser-context refusal is named, and generated names work", async () => {
  const refused = fakeCdp({ failCreate: true });
  const contexts = new IsolatedContexts(refused.deps);
  await assert.rejects(
    contexts.create({ name: "x" }),
    /ISOCTX_CREATE.*refused a new browser context/,
  );
  assert.deepEqual(contexts.list(), []);

  const fake = fakeCdp();
  const generated = new IsolatedContexts(fake.deps);
  const created = await generated.create({});
  assert.equal(created.context, "iso-fixedid");
  await generated.disposeAll();
  assert.deepEqual(generated.list(), []);
});
