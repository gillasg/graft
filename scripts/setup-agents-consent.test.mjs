// The one-command setup must never write another agent's config without an explicit yes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const setup = readFileSync(new URL("./setup.mjs", import.meta.url), "utf8");

test("setup.mjs connects coding agents only after consent", () => {
  const body = setup.slice(setup.indexOf("async function connectAgents()"));
  const consent = body.indexOf("agentsConsent(found)");
  const connect = body.indexOf('connect({ name: "graft"');
  assert.ok(
    consent > 0 && connect > consent,
    "the consent check runs before any config is written",
  );
  assert.match(setup, /if \(args\.has\("--connect-agents"\)\) return true;/);
  assert.match(setup, /if \(yes \|\| !process\.stdin\.isTTY \|\| process\.env\.CI\) return false;/);
});
