import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearOwner, mayTakeOver, probeOwner, serveOwner } from "../dist/core-owner.js";

const unixOnly = { skip: process.platform === "win32" ? "Unix socket file" : false };
const id = (build, schema = 14, protocol = "1.8") => ({
  pid: process.pid,
  protocol,
  schema,
  build,
});

test("only a newer build that keeps the store schema may take over", () => {
  assert.equal(mayTakeOver(id(2), id(1)), true);
  assert.equal(mayTakeOver(id(1), id(1)), false);
  assert.equal(mayTakeOver(id(1), id(2)), false);
  assert.equal(mayTakeOver(id(9, 13), id(1, 14)), false, "never onto a newer schema");
  assert.equal(mayTakeOver(id(1, 14, "1.9"), id(5, 14, "1.8")), true);
  assert.equal(mayTakeOver(id(9, 14, "1.7"), id(1, 14, "1.8")), false);
});

test("an older owner yields to a newer build; a same build is refused", unixOnly, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-owner-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const address = join(directory, "core-owner.sock");
  let stopOld;
  let yielded = false;
  stopOld = await serveOwner(address, {
    identity: id(1),
    onYield: () => {
      yielded = true;
      void stopOld();
    },
  });
  await assert.rejects(clearOwner(directory, address, { identity: id(1) }), /EADDRINUSE/);
  await clearOwner(directory, address, { identity: id(2), releaseMs: 3000 });
  assert.equal(yielded, true);
  const stopNew = await serveOwner(address, { identity: id(2) });
  const probe = await probeOwner(address, 1000);
  assert.equal(probe.kind, "owner");
  assert.equal(probe.identity.build, 2);
  probe.socket.destroy();
  await stopNew();
});

test("an owner that connects but never says hello counts as stalled", unixOnly, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-owner-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const address = join(directory, "core-owner.sock");
  const silent = createServer(() => undefined);
  await new Promise((resolve) => silent.listen(address, resolve));
  assert.equal((await probeOwner(address, 200)).kind, "stalled");
  // No recorded pid to end: the start is refused rather than guessing.
  await assert.rejects(clearOwner(directory, address, { stallMs: 200 }), /stalled/);
  await new Promise((resolve) => silent.close(resolve));
});

test("an owner whose socket file was removed binds it again", unixOnly, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "graft-owner-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const address = join(directory, "core-owner.sock");
  const stop = await serveOwner(address, { identity: id(1), reviveMs: 50 });
  unlinkSync(address);
  const deadline = Date.now() + 3000;
  while (!existsSync(address) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.equal(existsSync(address), true);
  const probe = await probeOwner(address, 1000);
  assert.equal(probe.kind, "owner");
  probe.socket.destroy();
  await stop();
});
