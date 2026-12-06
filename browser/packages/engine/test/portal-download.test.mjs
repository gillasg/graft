// A fetched file is validated by its first bytes before it is written, and a per-host minimum
// interval keeps repeated exports under the site's limit. A WAF's 200 text/html page must never
// become a broken .pdf.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  DOWNLOAD_CHECK_SOURCE,
  base64Head,
  bytesHead,
  checkDownloadContent,
  HostPacer,
  pacingDelay,
  sniffFileKind,
} from "../dist/portal-download.js";

test("the first bytes name the file, whatever the site called it", () => {
  assert.equal(sniffFileKind("%PDF-1.7\n"), "pdf");
  assert.equal(sniffFileKind("PK\u0003\u0004rest"), "zip");
  assert.equal(sniffFileKind("\u0089PNG\r\n"), "png");
  assert.equal(sniffFileKind("\u00ff\u00d8\u00ff\u00e0"), "jpeg");
  assert.equal(sniffFileKind("GIF89a"), "gif");
  assert.equal(sniffFileKind('{"a":1}'), "json");
  assert.equal(sniffFileKind("  <!doctype html><html>"), "html");
  assert.equal(sniffFileKind("plain words"), "text");
  assert.equal(sniffFileKind(""), "empty");
  assert.equal(bytesHead(new TextEncoder().encode("%PDF-1.4 body")), "%PDF-1.4 body");
  assert.equal(base64Head(Buffer.from("%PDF-1.7").toString("base64")), "%PDF-1.7");
});

test("expect: 'pdf' accepts a real PDF and rejects an HTML challenge page", () => {
  assert.deepEqual(checkDownloadContent({ expect: "pdf", head: "%PDF-1.7", bytes: 9 }).ok, true);
  const wall = checkDownloadContent({
    expect: "pdf",
    contentType: "text/html",
    head: "<html><body>The requested URL was rejected</body></html>",
    bytes: 52,
    status: 200,
  });
  assert.equal(wall.ok, false);
  assert.match(wall.reason, /HTML page instead of a file/);
  const wrong = checkDownloadContent({ expect: "pdf", head: "PK\u0003\u0004", bytes: 4 });
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /expected PDF, but the first bytes are zip/);
});

test("expect: 'json', zip, png, jpeg and binary each check their own bytes", () => {
  assert.equal(checkDownloadContent({ expect: "json", head: '{"a":1}', bytes: 7 }).ok, true);
  assert.equal(checkDownloadContent({ expect: "zip", head: "PK\u0003\u0004", bytes: 4 }).ok, true);
  assert.equal(checkDownloadContent({ expect: "png", head: "\u0089PNG", bytes: 4 }).ok, true);
  assert.equal(
    checkDownloadContent({ expect: "jpeg", head: "\u00ff\u00d8\u00ff", bytes: 3 }).ok,
    true,
  );
  assert.equal(
    checkDownloadContent({ expect: "binary", head: "\u0000\u0001\u0002", bytes: 3 }).ok,
    true,
  );
  assert.equal(checkDownloadContent({ expect: "binary", head: "<html>", bytes: 6 }).ok, false);
  assert.equal(checkDownloadContent({ expect: "pdf", head: "", bytes: 0 }).ok, false);
});

test("per-host pacing spaces calls by the minimum interval", () => {
  let now = 1_000;
  const pacer = new HostPacer(() => now);
  assert.equal(pacer.take("portal.example", 45_000), 0);
  assert.equal(pacer.take("portal.example", 45_000), 45_000);
  now += 10_000;
  // The second call starts at 46_000; the third may not start before 91_000.
  assert.equal(pacer.take("portal.example", 45_000), 80_000);
  // Another host is paced on its own clock.
  assert.equal(pacer.take("other.example", 45_000), 0);
  now = 200_000;
  assert.equal(pacer.take("portal.example", 45_000), 0);
  assert.equal(pacingDelay(undefined, 5_000, 45_000), 0);
  assert.equal(pacingDelay(1_000, 1_000, 45_000), 45_000);
  assert.equal(pacingDelay(1_000, 46_000, 45_000), 0);
});

test("the sandbox source embeds the same checks, so the page and the engine cannot drift", () => {
  const sandbox = vm.createContext({});
  vm.runInContext(DOWNLOAD_CHECK_SOURCE, sandbox);
  const check = vm.runInContext("__checkDownloadContent", sandbox);
  assert.equal(check({ expect: "pdf", head: "%PDF-1.7", bytes: 9 }).ok, true);
  assert.equal(
    check({ expect: "pdf", contentType: "text/html", head: "<html>wall</html>", bytes: 17 }).ok,
    false,
  );
  const delay = vm.runInContext("__pacingDelay", sandbox);
  assert.equal(delay(1_000, 1_000, 45_000), 45_000);
});
