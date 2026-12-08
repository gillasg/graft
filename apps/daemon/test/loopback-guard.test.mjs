import assert from "node:assert/strict";
import test from "node:test";
import { loopbackHosts, loopbackRefusal } from "../dist/loopback-guard.js";

const hosts = loopbackHosts(4100);
const req = (headers, method = "GET") => ({ headers, method });

test("only this machine's names and port pass the Host check", () => {
  for (const host of ["127.0.0.1:4100", "localhost:4100", "[::1]:4100", "LOCALHOST:4100"])
    assert.equal(loopbackRefusal(req({ host }), hosts), undefined);
  for (const host of ["evil.com:4100", "127.0.0.1:9999", "", "127.0.0.1.nip.io:4100"])
    assert.equal(loopbackRefusal(req({ host }), hosts)?.status, 421);
});

test("cross-site browser requests are refused unless they come from the extension", () => {
  const host = "127.0.0.1:4100";
  assert.equal(
    loopbackRefusal(
      req({ host, "sec-fetch-site": "cross-site", origin: "https://evil.com" }),
      hosts,
    )?.status,
    403,
  );
  assert.equal(
    loopbackRefusal(
      req({ host, "sec-fetch-site": "cross-site", origin: "chrome-extension://abc" }),
      hosts,
    ),
    undefined,
  );
  assert.equal(loopbackRefusal(req({ host, "sec-fetch-site": "same-origin" }), hosts), undefined);
});

test("mutating requests must be JSON; form posts are refused", () => {
  const host = "127.0.0.1:4100";
  for (const type of [
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
  ])
    assert.equal(loopbackRefusal(req({ host, "content-type": type }, "POST"), hosts)?.status, 415);
  assert.equal(
    loopbackRefusal(
      req({ host, "content-type": "application/json; charset=utf-8" }, "POST"),
      hosts,
    ),
    undefined,
  );
  assert.equal(loopbackRefusal(req({ host }, "POST"), hosts), undefined);
  assert.equal(
    loopbackRefusal(req({ host, "content-type": "text/plain" }, "GET"), hosts),
    undefined,
  );
});
