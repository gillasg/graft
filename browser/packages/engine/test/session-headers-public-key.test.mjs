import assert from "node:assert/strict";
import test from "node:test";
import {
  rememberSessionHeaders,
  sessionHeadersFor,
} from "../dist/native-browser-session-headers.js";

test("the page's public API key header is borrowed for mapped calls (Airbnb staysSearch)", () => {
  rememberSessionHeaders("https://www.airbnb.example/api/v3/StaysSearch", {
    "X-Airbnb-API-Key": "d306zoyjsyarp7ifhu67rjxn52tv0t20",
    "x-airbnb-graphql-platform": "web",
    cookie: "sid=secret",
  });
  const borrowed = sessionHeadersFor("https://www.airbnb.example/api/v3/Other");
  assert.equal(borrowed["x-airbnb-api-key"], "d306zoyjsyarp7ifhu67rjxn52tv0t20");
  assert.equal(borrowed.cookie, undefined);
  assert.equal(borrowed["x-airbnb-graphql-platform"], undefined);
});

test("a sealed or hidden key is never remembered", () => {
  rememberSessionHeaders("https://sealed.example/api", {
    "x-sealed-api-key": "graft-sealed:abc123def456",
  });
  assert.deepEqual(sessionHeadersFor("https://sealed.example/api"), {});
});
