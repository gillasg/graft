import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_KEY,
  PERMISSION_MODES,
  isPermissionMode,
  permissionDirective,
  permissionModeDetail,
  permissionModeLabel,
} from "../dist/permission-mode.js";

test("three explicit modes, guard by default", () => {
  assert.deepEqual([...PERMISSION_MODES], ["read-only", "guard", "full-access"]);
  assert.equal(DEFAULT_PERMISSION_MODE, "guard");
  assert.equal(PERMISSION_MODE_KEY, "graftPermissionMode");
  assert.equal(isPermissionMode("read-only"), true);
  assert.equal(isPermissionMode("sometimes"), false);
  assert.equal(isPermissionMode(undefined), false);
});

test("each mode says what it allows in plain words", () => {
  assert.equal(permissionModeLabel("read-only"), "Read-only");
  assert.equal(permissionModeLabel("guard"), "Guard");
  assert.equal(permissionModeLabel("full-access"), "Full access");
  assert.match(permissionModeDetail("read-only"), /cannot click, type, submit/);
  assert.match(permissionDirective("read-only"), /Do not click, type, submit/);
  assert.match(permissionDirective("full-access"), /without asking to confirm/);
  // The default adds nothing: the prompt already says to ask before the unexpected.
  assert.equal(permissionDirective("guard"), "");
});
