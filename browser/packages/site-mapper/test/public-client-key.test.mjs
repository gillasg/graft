import assert from "node:assert/strict";
import test from "node:test";
import {
  isLiveHeader,
  isSessionSecretHeader,
  withoutSessionValues,
} from "../dist/session-headers.js";

test("a site's public client key is refreshed from the live tab on every call", () => {
  assert.equal(isLiveHeader("X-Airbnb-API-Key"), true);
  assert.equal(isLiveHeader("x-shop-client-id"), true);
  assert.equal(isLiveHeader("x-csrf-token"), true);
  assert.equal(isLiveHeader("x-airbnb-graphql-platform"), false);
  assert.equal(isLiveHeader("content-type"), false);
});

test("the public key is never mistaken for the user's session secret", () => {
  assert.equal(isSessionSecretHeader("x-airbnb-api-key"), false);
  const kept = withoutSessionValues({ "x-airbnb-api-key": "d306zoyjsyarp7ifhu67rjxn52tv0t20" });
  assert.equal(kept["x-airbnb-api-key"], "d306zoyjsyarp7ifhu67rjxn52tv0t20");
});
