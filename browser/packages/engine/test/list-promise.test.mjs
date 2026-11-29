// Batch 2: agents wrote page.frames().find(...) / .map(...) without await (PyPI, Stack Overflow,
// itch.io) and (await page.network.stop()).map(...) (npm); each crashed with "is not a function".
import assert from "node:assert/strict";
import test from "node:test";
import { browserCapabilityApi } from "../dist/code-api-hooks.js";

const piece = (name) => {
  const start = browserCapabilityApi.indexOf(`function ${name}(`);
  const end = browserCapabilityApi.indexOf("\nfunction ", start + 1);
  return browserCapabilityApi.slice(start, end);
};
const listPromise = new Function(`${piece("__listPromise")}\nreturn __listPromise;`)();
const networkStop = (call) =>
  new Function("__call", `async ${piece("__networkStop")}\nreturn __networkStop;`)(call);

const frames = () =>
  listPromise(
    Promise.resolve([{ url: "https://a.test" }, { url: "https://hcaptcha.test" }]),
    "page.frames",
  );

test("an un-awaited page.frames() still answers array methods", async () => {
  assert.equal(
    (await frames().find((f) => f.url.includes("hcaptcha"))).url,
    "https://hcaptcha.test",
  );
  assert.deepEqual(await frames().map((f) => f.url), ["https://a.test", "https://hcaptcha.test"]);
  assert.equal((await frames()).length, 2);
  assert.ok(Array.isArray(await frames()));
  assert.throws(() => {
    for (const f of frames()) void f;
  }, /await page\.frames\(\)/);
});

test("page.network.stop() resolves to the recorded requests as an array", async () => {
  const calls = [];
  const call = async (request) => {
    calls.push(request.network);
    return request.network === "list"
      ? [{ url: "https://x.test/api", method: "POST" }]
      : { stopped: true };
  };
  const net = await listPromise(networkStop(call)({ tabId: 1 }), "page.network.stop");
  assert.deepEqual(calls, ["list", "stop"]);
  assert.ok(Array.isArray(net));
  assert.deepEqual(
    net.map((r) => r.method),
    ["POST"],
  );
  assert.equal(net.stopped, true);
  const empty = await networkStop(async (r) =>
    r.network === "list" ? Promise.reject(new Error("Not recording")) : {},
  )({});
  assert.deepEqual(empty, []);
});
