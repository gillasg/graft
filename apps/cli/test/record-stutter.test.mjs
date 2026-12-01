// record stop: a stuttering take fails by default; --allow-stutter keeps it with a warning.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dropFrames, stutterVerdict } from "../dist/record-truth.js";

const smooth = { frames: 1000, dropped: 1, dup: 2 };
const choppy = { frames: 1000, dropped: 30, dup: 10 };

test("a smooth take passes either way", () => {
  assert.deepEqual(stutterVerdict(smooth, false), { code: 0 });
  assert.deepEqual(stutterVerdict(smooth, true), { code: 0 });
});

test("a stuttering take is refused by default", () => {
  const verdict = stutterVerdict(choppy, false);
  assert.equal(verdict.code, 1);
  assert.match(verdict.message, /refused/);
});

test("--allow-stutter keeps the take and still reports the numbers", () => {
  const verdict = stutterVerdict(choppy, true);
  assert.equal(verdict.code, 0);
  assert.match(verdict.message, /^Warning: ffmpeg dropped 30 and duplicated 10 of 1000/);
  assert.match(verdict.message, /--allow-stutter/);
});

test("the Chess.com take (6% dropped, 6% duplicated) is refused", () => {
  const verdict = stutterVerdict({ frames: 14674, dropped: 928, dup: 929 }, false);
  assert.equal(verdict.code, 1);
  assert.match(verdict.message, /refused/);
});

test("raw frames go once clip.mp4 is written, and stay when asked or still needed", () => {
  const folder = mkdtempSync(join(tmpdir(), "graft-rec-"));
  const frames = join(folder, "frames");
  const make = () => {
    mkdirSync(frames, { recursive: true });
    writeFileSync(join(frames, "000001.jpg"), "x");
  };
  make();
  assert.equal(dropFrames(folder, {}), false, "no clip yet: frames stay");
  writeFileSync(join(folder, "clip.mp4"), "mp4");
  assert.equal(dropFrames(folder, { keepFrames: true }), false);
  assert.equal(dropFrames(folder, { deferred: true }), false);
  assert.ok(existsSync(frames));
  assert.equal(dropFrames(folder, {}), true);
  assert.equal(existsSync(frames), false);
  rmSync(folder, { recursive: true, force: true });
});
