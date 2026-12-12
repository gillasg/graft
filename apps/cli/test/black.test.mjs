// `graft black <args...>`: resolution order, verbatim forwarding, inherited stdin and exit codes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BLACK_NOT_FOUND_EXIT,
  blackNotFoundMessage,
  blackSearchPaths,
  resolveGraftBlack,
} from "../dist/black.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const cliDir = dirname(cli);
const realSibling = resolve(cliDir, "..", "..", "..", "..", "graft-black", "dist", "cli.js");

const FAKE = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "__signal__") process.kill(process.pid, "SIGTERM");
if (args[0] === "--wait-signal") {
  process.on("SIGTERM", () => { process.stdout.write("child-got-SIGTERM\\n", () => process.exit(42)); });
  process.stdout.write("READY\\n");
  setInterval(() => {}, 1000);
} else if (args[0] === "--echo-stdin") {
  process.stdin.on("end", () => process.exit(5));
  process.stdin.pipe(process.stdout);
} else {
  process.stderr.write("fake-stderr\\n");
  process.stdout.write(JSON.stringify({ argv: args }) + "\\n");
  process.exit(Number(process.env.FAKE_BLACK_EXIT ?? 0));
}
`;

async function temp(t) {
  const home = await mkdtemp(join(tmpdir(), "graft-black-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function writeFake(home, name = "cli.js") {
  const file = join(home, name);
  await writeFile(file, FAKE);
  return file;
}

function graft(args, { env = {}, input } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolvePromise({ code, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

test("resolution: GRAFT_BLACK_BIN to a .js file runs under node, to an executable directly", async (t) => {
  const home = await temp(t);
  const js = await writeFake(home);
  assert.deepEqual(resolveGraftBlack({ env: { GRAFT_BLACK_BIN: js } }), {
    file: js,
    viaNode: true,
    source: "env",
    searched: [js],
  });
  const bin = await writeFake(home, "graft-black-bin");
  await chmod(bin, 0o755);
  const found = resolveGraftBlack({ env: { GRAFT_BLACK_BIN: bin } });
  assert.equal(found?.source, "env");
  assert.equal(found?.viaNode, false);
  assert.equal(found?.file, bin);
});

test("resolution: a set GRAFT_BLACK_BIN that is missing is authoritative, never a fallback", async (t) => {
  const home = await temp(t);
  const missing = join(home, "missing", "cli.js");
  const binDir = join(home, "bin");
  await mkdir(binDir);
  await writeFile(join(binDir, "graft-black"), FAKE, { mode: 0o755 });
  const env = { GRAFT_BLACK_BIN: missing, PATH: binDir };
  assert.equal(resolveGraftBlack({ env, cliDir: join(home, "dist") }), undefined);
  assert.deepEqual(blackSearchPaths({ env, cliDir: join(home, "dist") }), [missing]);
  const message = blackNotFoundMessage({ env, cliDir: join(home, "dist") });
  assert.match(message, /was not found\. Searched, in order:/);
  assert.ok(message.includes(`\n  1. ${missing}`));
  assert.ok(message.includes(missing));
  assert.match(message, /cloning graft-black beside/);
  assert.match(message, /PATH/);
  assert.match(message, /GRAFT_BLACK_BIN/);
});

test("resolution: sibling checkout beats PATH, and searched paths stay in order", async (t) => {
  const home = await temp(t);
  const dist = join(home, "graft", "apps", "cli", "dist");
  const sibling = join(home, "graft-black", "dist", "cli.js");
  await mkdir(dirname(sibling), { recursive: true });
  await writeFile(sibling, FAKE);
  const binDir = join(home, "bin");
  await mkdir(binDir);
  await writeFile(join(binDir, "graft-black"), FAKE, { mode: 0o755 });
  const sep = process.platform === "win32" ? ";" : ":";
  const env = { PATH: [binDir, join(home, "empty")].join(sep) };
  assert.deepEqual(resolveGraftBlack({ env, cliDir: dist }), {
    file: sibling,
    viaNode: true,
    source: "sibling",
    searched: [sibling],
  });
});

test("resolution: PATH executable is found, and not-found lists sibling then PATH in order", async (t) => {
  const home = await temp(t);
  const dist = join(home, "graft", "apps", "cli", "dist");
  const sibling = join(home, "graft-black", "dist", "cli.js");
  const binDir = join(home, "bin");
  const emptyDir = join(home, "empty");
  await mkdir(binDir, { recursive: true });
  await mkdir(emptyDir, { recursive: true });
  const sep = process.platform === "win32" ? ";" : ":";
  const names =
    process.platform === "win32" ? ["graft-black.exe", "graft-black.cmd"] : ["graft-black"];
  const pathFile = join(binDir, names[0]);
  await writeFile(pathFile, FAKE, { mode: 0o755 });
  const env = { PATH: [binDir, emptyDir].join(sep) };
  const found = resolveGraftBlack({ env, cliDir: dist });
  assert.equal(found?.source, "path");
  assert.equal(found?.file, pathFile);
  assert.equal(found?.viaNode, false);
  assert.deepEqual(found?.searched.slice(0, 2), [sibling, pathFile]);

  await rm(binDir, { recursive: true, force: true });
  assert.equal(resolveGraftBlack({ env, cliDir: dist }), undefined);
  const searched = blackSearchPaths({ env, cliDir: dist });
  assert.equal(searched[0], sibling);
  assert.ok(searched.includes(join(binDir, names[0])));
  assert.ok(searched.includes(join(emptyDir, names[0])));
  const message = blackNotFoundMessage({ env, cliDir: dist });
  assert.ok(message.indexOf(sibling) < message.indexOf(join(binDir, names[0])));
});

test(
  "passthrough: argv verbatim, stdin inherited, exit code forwarded",
  { timeout: 120_000 },
  async (t) => {
    const home = await temp(t);
    const fake = await writeFake(home);
    const env = { GRAFT_BLACK_BIN: fake, FAKE_BLACK_EXIT: "7" };
    const run = await graft(["black", "warm-status", "--json", "--flag=val", "--", "--weird"], {
      env,
    });
    assert.equal(run.code, 7);
    assert.deepEqual(JSON.parse(run.stdout).argv, [
      "warm-status",
      "--json",
      "--flag=val",
      "--",
      "--weird",
    ]);
    assert.equal(run.stderr, "fake-stderr\n");

    const separated = await graft(["black", "--", "warm-status", "--json"], {
      env: { GRAFT_BLACK_BIN: fake },
    });
    assert.equal(separated.code, 0);
    assert.deepEqual(JSON.parse(separated.stdout).argv, ["warm-status", "--json"]);

    const echoed = await graft(["black", "--echo-stdin"], {
      env: { GRAFT_BLACK_BIN: fake },
      input: "hello\nstdin\n",
    });
    assert.equal(echoed.code, 5);
    assert.equal(echoed.stdout, "hello\nstdin\n");
  },
);

test(
  "passthrough: a child killed by a signal exits 128 + signo",
  { timeout: 120_000 },
  async (t) => {
    if (process.platform === "win32") return t.skip("signal exit codes are POSIX");
    const home = await temp(t);
    const fake = await writeFake(home);
    const run = await graft(["black", "__signal__"], { env: { GRAFT_BLACK_BIN: fake } });
    assert.equal(run.code, 128 + 15);
  },
);

test(
  "passthrough: SIGTERM to graft is forwarded to graft-black",
  { timeout: 120_000 },
  async (t) => {
    if (process.platform === "win32") return t.skip("signal forwarding is POSIX here");
    const home = await temp(t);
    const fake = await writeFake(home);
    const child = spawn(process.execPath, [cli, "black", "--wait-signal"], {
      env: { ...process.env, GRAFT_BLACK_BIN: fake },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("READY\n") && !child.killed) child.kill("SIGTERM");
    });
    const code = await new Promise((resolvePromise, reject) => {
      child.once("error", reject);
      child.once("close", resolvePromise);
    });
    assert.equal(code, 42);
    assert.match(stdout, /child-got-SIGTERM/);
  },
);

test(
  "not found through the CLI: searched path, install hint, exit 127, no stack trace",
  { timeout: 120_000 },
  async (t) => {
    const home = await temp(t);
    const missing = join(home, "missing", "cli.js");
    const run = await graft(["black", "warm-status", "--json"], {
      env: { GRAFT_BLACK_BIN: missing },
    });
    assert.equal(run.code, BLACK_NOT_FOUND_EXIT);
    assert.equal(run.stdout, "");
    assert.ok(run.stderr.includes(missing), run.stderr);
    assert.match(run.stderr, /cloning graft-black beside/);
    assert.doesNotMatch(run.stderr, /\n\s+at\s/);
  },
);

test(
  "help: graft --help lists black, graft help black documents resolution",
  { timeout: 300_000 },
  async () => {
    const usage = await graft(["--help"]);
    assert.equal(usage.code, 0);
    assert.match(usage.stdout, /^\s+black\s+pass arguments through to graft-black/m);
    const help = await graft(["help", "black"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /GRAFT_BLACK_BIN/);
    assert.match(help.stdout, /sibling checkout/);
    assert.match(help.stdout, /128 \+/);
  },
);

test(
  "real graft-black: --help, warm-status --json and unknown commands are byte-identical",
  { timeout: 300_000 },
  async (t) => {
    if (!existsSync(realSibling)) return t.skip("no sibling graft-black checkout beside this one");
    const home = await temp(t);
    const env = { GRAFT_BLACK_HOME: join(home, "black-home") };
    const direct = (args) =>
      new Promise((resolvePromise, reject) => {
        const child = spawn(process.execPath, [realSibling, ...args], {
          env: { ...process.env, ...env },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.once("error", reject);
        child.once("close", (code) => resolvePromise({ code, stdout, stderr }));
        child.stdin.end();
      });
    for (const args of [["--help"], ["warm-status", "--json"], ["nonsense-cmd"]]) {
      const viaGraft = await graft(["black", ...args], { env });
      const viaDirect = await direct(args);
      assert.equal(viaGraft.code, viaDirect.code, args.join(" "));
      assert.equal(viaGraft.stdout, viaDirect.stdout, `${args.join(" ")} stdout`);
      assert.equal(viaGraft.stderr, viaDirect.stderr, `${args.join(" ")} stderr`);
    }
  },
);
