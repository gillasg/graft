// The launchctl bootstrap failure line install.mjs logs instead of launchctl's bare errno.
import assert from "node:assert/strict";
import test from "node:test";
import { describeBootstrapFailure } from "../scripts/launch-agent.mjs";

test("error 5 is decoded: the old job may still be unloading or already loaded", () => {
  const line = describeBootstrapFailure(
    new Error(
      "Command failed: launchctl bootstrap gui/501 /path/plist\nBootstrap failed: 5: Input/output error\n",
    ),
  );
  assert.match(line, /error 5, Input\/output error/);
  assert.match(line, /still have been unloading|already loaded/);
  assert.match(line, /load -w/);
});

test("stderr from execFileSync is used, and other failures keep their own line", () => {
  const error = Object.assign(new Error("exit 1"), {
    stderr: "Bootstrap failed: 113: could not find label\n",
    stdout: "",
  });
  assert.match(describeBootstrapFailure(error), /could not find label/);
  assert.match(
    describeBootstrapFailure(new Error("spawn launchctl ENOENT")),
    /spawn launchctl ENOENT/,
  );
  assert.match(describeBootstrapFailure(undefined), /unknown error/);
});
