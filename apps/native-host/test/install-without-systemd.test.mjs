// A clean install must finish on a Linux box with no systemd (a container, some WSL images):
// the host, manifests and data still install, and only the background service is skipped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const install = readFileSync(new URL("../scripts/install.mjs", import.meta.url), "utf8");

test("install.mjs probes for systemd before it writes or enables a unit", () => {
  const body = install.slice(install.indexOf("function installService()"));
  const probe = body.indexOf("systemdAvailable()");
  const unit = body.indexOf("installSystemdUserService()");
  assert.ok(probe > 0 && unit > probe, "the probe runs before the unit is installed");
});

test("without systemd the install says how to run the daemon instead of failing", () => {
  assert.match(install, /No systemd here, so Graft did not install a background service\./);
  assert.match(install, /--daemon-supervisor/);
  assert.match(install, /if \(service\) say\(`Service: \$\{servicePath\(\)\}`\);/);
});
