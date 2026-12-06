// A site that answers 200 text/html where JSON or a file was expected is a soft block, not data.
// F5 BIG-IP ASM (bobcmn/TSPD), Cloudflare, Akamai, an image CAPTCHA, a 429 and a proxy failure each
// get their own code so a caller stops (or waits) instead of retrying a wall.
import assert from "node:assert/strict";
import test from "node:test";
import {
  detectSoftBlock,
  PortalBlockError,
  portalHandoffHint,
  softBlockMessage,
} from "../dist/portal-challenge.js";

const F5_JSON = `<html><head><script src="/TSPD/?type=18"></script>
<script>var x = "bobcmn";</script></head><body>
The requested URL was rejected. Please consult with your administrator.
Your support ID is: 1234567890</body></html>`;

const F5_CAPTCHA = `<html><body><h1>Request Rejected</h1>
<p>What code is in the image?</p><img src="/TSPD/captcha"></body></html>`;

test("F5 BIG-IP ASM's 200 text/html answer is WAF_CHALLENGE, not JSON", () => {
  const block = detectSoftBlock({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: F5_JSON,
    expected: "json",
  });
  assert.equal(block.code, "WAF_CHALLENGE");
  assert.equal(block.vendor, "f5");
  assert.equal(block.retryable, false);
  assert.match(block.reason, /F5/);
});

test("F5's image CAPTCHA is CAPTCHA_REQUIRED, not a generic WAF wall", () => {
  const block = detectSoftBlock({ status: 200, contentType: "text/html", body: F5_CAPTCHA });
  assert.equal(block.code, "CAPTCHA_REQUIRED");
  assert.match(softBlockMessage(block), /CAPTCHA_REQUIRED: .*human check/);
});

test("Cloudflare, Akamai and a bare 200 HTML answer where a PDF was expected are walls", () => {
  assert.equal(
    detectSoftBlock({
      status: 200,
      contentType: "text/html",
      body: "<html><title>Just a moment...</title><script src='/cdn-cgi/challenge-platform/x'></script>",
    }).vendor,
    "cloudflare",
  );
  assert.equal(
    detectSoftBlock({
      status: 200,
      contentType: "text/html",
      body: "<html><body>Access Denied Reference #18.abc</body></html>",
    }).vendor,
    "akamai",
  );
  const bare = detectSoftBlock({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><html><body><h1>Please try again</h1></body></html>",
    expected: "pdf",
  });
  assert.equal(bare.code, "WAF_CHALLENGE");
  assert.match(bare.reason, /PDF/);
});

test("a 429 with Retry-After is RATE_LIMITED with the wait it asked for", () => {
  const block = detectSoftBlock({
    status: 429,
    headers: { "Retry-After": "45" },
    contentType: "text/html",
  });
  assert.equal(block.code, "RATE_LIMITED");
  assert.equal(block.retryable, true);
  assert.equal(block.retryAfterMs, 45_000);
  assert.match(portalHandoffHint(block), /wait 45s/);
});

test("proxy net:: failures are PROXY_ERROR; empty responses only after a burst", () => {
  for (const netError of [
    "net::ERR_SOCKS_CONNECTION_FAILED",
    "net::ERR_PROXY_CONNECTION_FAILED",
    "net::ERR_TUNNEL_CONNECTION_FAILED",
  ]) {
    const block = detectSoftBlock({ netError });
    assert.equal(block.code, "PROXY_ERROR", netError);
    assert.equal(block.retryable, true, netError);
  }
  assert.equal(detectSoftBlock({ netError: "net::ERR_EMPTY_RESPONSE" }), null);
  assert.equal(
    detectSoftBlock({ netError: "net::ERR_EMPTY_RESPONSE", repeatedEmpty: 3 }).code,
    "RATE_LIMITED",
  );
});

test("an ordinary JSON answer and an ordinary 404 are not blocks", () => {
  assert.equal(
    detectSoftBlock({
      status: 200,
      contentType: "application/json",
      body: '{"ok":true}',
      expected: "json",
    }),
    null,
  );
  assert.equal(
    detectSoftBlock({
      status: 404,
      contentType: "text/html",
      body: "<html><body>Not found</body></html>",
      expected: "json",
    }),
    null,
  );
});

test("a thrown block keeps its code and names the one safe next move", () => {
  const error = new PortalBlockError({
    code: "CAPTCHA_REQUIRED",
    reason: "the site wants a human check",
    retryable: false,
  });
  assert.match(
    error.message,
    /^CAPTCHA_REQUIRED: the site wants a human check; Next: await bu\.handoff/,
  );
  assert.equal(error.block.code, "CAPTCHA_REQUIRED");
});
