// Proxy launch arguments and the PAC routing compiler: a per-launch proxy, or domain rules that
// compile to a local PAC file with SOCKS5 remote DNS, validated before Chrome sees them.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  clearProxyConfig,
  compilePac,
  parseProxyRule,
  parseProxyServer,
  proxyConfigFromFlags,
  proxyPlan,
  proxyRuleMatches,
  proxyServerAddress,
  readProxyConfig,
  saveProxyConfig,
  validateProxyConfig,
} from "../apps/bridge/dist/commands/proxy.js";
import { profileArgs } from "../apps/bridge/dist/commands/profile.js";

test("proxy addresses are normalized, and socks5h keeps SOCKS5 remote DNS", () => {
  assert.deepEqual(parseProxyServer("socks5h://127.0.0.1:1080"), {
    scheme: "socks5",
    host: "127.0.0.1",
    port: 1080,
  });
  assert.equal(proxyServerAddress("SOCKS5://Proxy.Example:1080"), "socks5://proxy.example:1080");
  assert.equal(proxyServerAddress("http://proxy.example"), "http://proxy.example:80");
  assert.equal(proxyServerAddress("socks4://10.0.0.2"), "socks4://10.0.0.2:1080");
  // Credentials in the flag would be sent in clear by Chrome: refused, with the local-proxy fix.
  assert.throws(
    () => parseProxyServer("socks5://user:pass@127.0.0.1:1080"),
    /does not take a username/,
  );
  assert.throws(() => parseProxyServer("ftp://127.0.0.1:21"), /not a proxy scheme/);
  assert.throws(() => parseProxyServer("socks5://127.0.0.1:99999"), /not a proxy port/);
});

test("rules match a domain and its subdomains, and compile to a PAC file", () => {
  assert.equal(proxyRuleMatches("*.gov.in", "portal.gov.in"), true);
  assert.equal(proxyRuleMatches("*.gov.in", "gov.in"), true);
  assert.equal(proxyRuleMatches("*.gov.in", "notgov.in"), false);
  assert.equal(proxyRuleMatches("example.org", "a.example.org"), true);
  assert.deepEqual(parseProxyRule("*.gov.in=socks5://127.0.0.1:1080"), {
    pattern: "*.gov.in",
    server: "socks5://127.0.0.1:1080",
  });
  assert.throws(() => parseProxyRule("socks5://127.0.0.1:1080"), /needs pattern=proxy/);
  assert.throws(() => parseProxyRule("bad pattern=socks5://x:1"), /not a host/);

  const pac = compilePac({ rules: ["*.gov.in=socks5://127.0.0.1:1080"] });
  assert.match(pac, /function FindProxyForURL\(url, host\)/);
  assert.match(pac, /shExpMatch\(host, "\*\.gov\.in"\)/);
  assert.match(pac, /SOCKS5 127\.0\.0\.1:1080/);
  assert.match(pac, /return "DIRECT";/);
  const fallback = compilePac({
    server: "http://fallback.example:8080",
    rules: ["one.example=socks5://127.0.0.1:1080"],
  });
  assert.match(fallback, /return "PROXY fallback\.example:8080";/);
});

test("a proxy plan gives Chrome one flag: server, PAC file or explicit PAC URL", () => {
  assert.deepEqual(proxyPlan("/tmp/profile", undefined), { args: [] });
  assert.deepEqual(proxyPlan("/tmp/profile", { server: "socks5://127.0.0.1:1080" }), {
    args: ["--proxy-server=socks5://127.0.0.1:1080"],
  });
  const rules = proxyPlan("/tmp/profile", { rules: ["*.gov.in=socks5://127.0.0.1:1080"] });
  assert.equal(rules.args.length, 1);
  assert.match(rules.args[0], /^--proxy-pac-url=file:\/\/\/tmp\/profile\/proxy\.pac$/);
  assert.equal(rules.pacPath, "/tmp/profile/proxy.pac");
  assert.match(rules.pac, /SOCKS5 127\.0\.0\.1:1080/);
  assert.deepEqual(proxyPlan("/tmp/profile", { pacUrl: "https://example.test/proxy.pac" }), {
    args: ["--proxy-pac-url=https://example.test/proxy.pac"],
  });
});

test("a profile launch keeps the clean flags and adds the proxy flag", () => {
  const args = profileArgs("/tmp/profile", "https://example.test", {
    proxy: { server: "socks5://127.0.0.1:1080" },
  });
  assert.ok(args.includes("--proxy-server=socks5://127.0.0.1:1080"));
  assert.equal(args.at(-1), "https://example.test");
  // The same tells the managed-profile test forbids: real Chrome, not an automation build.
  for (const arg of args)
    assert.doesNotMatch(
      arg,
      /^--(enable-automation|remote-debugging|headless|disable-blink-features|user-agent|lang|window-size|test-type|no-sandbox)/,
    );
});

test("proxy settings validate, save, read back and clear", async () => {
  const directory = await mkdtemp(join(tmpdir(), "graft-proxy-"));
  try {
    assert.equal(await readProxyConfig(directory), undefined);
    const saved = await saveProxyConfig(directory, {
      server: "socks5h://127.0.0.1:1080",
      rules: ["*.gov.in=socks5://127.0.0.1:1080"],
    });
    assert.deepEqual(saved, {
      server: "socks5://127.0.0.1:1080",
      rules: ["*.gov.in=socks5://127.0.0.1:1080"],
    });
    assert.deepEqual(await readProxyConfig(directory), saved);
    const text = await readFile(join(directory, "proxy.json"), "utf8");
    assert.match(text, /socks5:\/\/127\.0\.0\.1:1080/);
    await clearProxyConfig(directory);
    assert.equal(await readProxyConfig(directory), undefined);
    assert.throws(() => validateProxyConfig({}), /need a server/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("launch flags become a validated config", () => {
  assert.deepEqual(
    proxyConfigFromFlags({
      server: "socks5h://127.0.0.1:1080",
      rules: ["*.gov.in=socks5://127.0.0.1:1080"],
    }),
    { server: "socks5://127.0.0.1:1080", rules: ["*.gov.in=socks5://127.0.0.1:1080"] },
  );
  assert.equal(proxyConfigFromFlags({}), undefined);
});
