// graft twin: bundle export/import, domain allowlist, 0600 modes, redaction and idempotent re-sync.
import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TwinError,
  parseBundle,
  readSealed,
  redactTwin,
  twinAllowlist,
  twinDomain,
  writeSealed,
} from "../dist/shadow-twin.js";
import { runTwin } from "../dist/twin-cmd.js";

const SECRET = "s3cr3t-session-value-9876";
const posix = process.platform !== "win32";

function fakeIo(dataRoot, overrides = {}) {
  const out = [];
  const err = [];
  const created = [];
  const execs = [];
  const abilities = {
    "shop.example": { "search.json": '{"name":"search"}' },
    "other.example": { "x.json": "{}" },
  };
  const written = {};
  const io = {
    dataRoot,
    source: "laptop",
    now: () => new Date("2026-12-08T10:00:00Z"),
    abilitySites: async () => Object.keys(abilities),
    readAbilities: async (site) => abilities[site] ?? {},
    writeAbility: async (site, file, body) => {
      const key = `${site}/${file}`;
      if (written[key] === body) return false;
      written[key] = body;
      return true;
    },
    listRoutines: async () => [
      {
        title: "Price",
        instruction: "Check price",
        schedule: { kind: "interval", minutes: 15 },
        sites: ["shop.example"],
      },
      ...created,
    ],
    createRoutine: async (routine) => void created.push(routine),
    exportCookies: async (domain, out) => {
      await writeFile(out, JSON.stringify([{ name: "sid", value: SECRET, domain }]));
      return { count: 1 };
    },
    exec: (command, args) => void execs.push([command, ...args]),
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    ...overrides,
  };
  return { io, out, err, created, execs, written };
}

const args = (positional, flags = {}) => ({ positional, flags });
const tempRoot = () => mkdtemp(join(tmpdir(), "graft-twin-"));

test("twinDomain normalizes hosts and refuses wildcards", () => {
  assert.equal(twinDomain("https://www.Shop.Example/path"), "shop.example");
  assert.throws(
    () => twinDomain("*"),
    (error) => error instanceof TwinError && error.code === "WILDCARD_REFUSED",
  );
  assert.throws(() => twinDomain("*.shop.example"), /wildcard/);
  assert.throws(() => twinDomain("../etc"), /not a domain/);
});

test("allowlist needs named domains or an explicit --all-domains", () => {
  assert.throws(() => twinAllowlist([], false, ["a.example"]), /--domains/);
  assert.deepEqual(twinAllowlist(["b.example,a.example"], false, []), ["a.example", "b.example"]);
  assert.deepEqual(twinAllowlist([], true, ["a.example", "*", "a.example"]), ["a.example"]);
  assert.throws(() => twinAllowlist(["a.example"], true, []), /not both/);
});

test("export writes a 0600 bundle with only allowlisted domains, and logs no cookie values", async () => {
  const root = await tempRoot();
  const { io, out } = fakeIo(root);
  const bundlePath = join(root, "out.json");
  assert.equal(
    await runTwin(args(["export"], { domains: "shop.example", out: bundlePath }), io),
    0,
  );
  if (posix) assert.equal((await stat(bundlePath)).mode & 0o777, 0o600);
  const bundle = parseBundle(await readFile(bundlePath, "utf8"));
  assert.deepEqual(bundle.domains, ["shop.example"]);
  assert.deepEqual(Object.keys(bundle.abilities), ["shop.example"]);
  assert.deepEqual(Object.keys(bundle.cookies), ["shop.example"]);
  assert.equal(bundle.routines.length, 1);
  assert.doesNotMatch(out.join(""), new RegExp(SECRET));
  const manifest = await readFile(join(root, "twin", "last-export.json"), "utf8");
  assert.doesNotMatch(manifest, new RegExp(SECRET));
  assert.equal(JSON.parse(manifest).cookieCount, 1);
});

test("export refuses a wildcard domain", async () => {
  const root = await tempRoot();
  const { io, err } = fakeIo(root);
  assert.equal(await runTwin(args(["export"], { domains: "*" }), io), 2);
  assert.match(err.join(""), /WILDCARD_REFUSED/);
});

test("import refuses a bundle other users can read", { skip: !posix }, async () => {
  const root = await tempRoot();
  const path = join(root, "open.json");
  await writeFile(path, "{}");
  await chmod(path, 0o644);
  await assert.rejects(readSealed(path), (error) => error.code === "UNSAFE_MODE");
});

test("import seals cookies, activates routines once and is idempotent", async () => {
  const laptop = fakeIo(await tempRoot());
  const bundlePath = join(laptop.io.dataRoot, "b.json");
  await runTwin(args(["export"], { domains: "shop.example", out: bundlePath }), laptop.io);
  const twinRoot = await tempRoot();
  const twin = fakeIo(twinRoot, { listRoutines: async () => twin.created });
  assert.equal(await runTwin(args(["import", bundlePath], { activate: true }), twin.io), 0);
  assert.equal(twin.created.length, 1);
  const cookieFile = join(twinRoot, "twin", "cookies", "shop.example.json");
  if (posix) assert.equal((await stat(cookieFile)).mode & 0o777, 0o600);
  assert.match(await readFile(cookieFile, "utf8"), new RegExp(SECRET));
  assert.equal(await runTwin(args(["import", bundlePath], { activate: true }), twin.io), 0);
  assert.equal(twin.created.length, 1);
  assert.match(twin.out.at(-1), /0 ability file\(s\) changed, 0 routine\(s\) created/);
  twin.out.length = 0;
  assert.equal(await runTwin(args(["status"], { json: true }), twin.io), 0);
  const status = twin.out.join("");
  assert.doesNotMatch(status, new RegExp(SECRET));
  assert.equal(JSON.parse(status).lastImport.routineCount, 1);
});

test("parseBundle rejects cookies outside the allowlist and unsafe ability names", () => {
  const base = {
    kind: "graft.shadow-twin",
    version: 1,
    createdAt: "",
    source: "",
    domains: ["a.example"],
    abilities: {},
    routines: [],
    cookies: {},
  };
  assert.throws(
    () =>
      parseBundle(JSON.stringify({ ...base, cookies: { "b.example": { count: 1, data: "[]" } } })),
    /outside/,
  );
  assert.throws(
    () => parseBundle(JSON.stringify({ ...base, abilities: { "a.example": { "../x": "" } } })),
    /unsafe/,
  );
});

test("redactTwin cuts cookie values from text", () => {
  const bundle = {
    cookies: { "a.example": { count: 1, data: JSON.stringify([{ value: SECRET }]) } },
  };
  assert.equal(redactTwin(`token ${SECRET}`, bundle), "token [redacted]");
});

test("sync copies over scp, imports remotely and removes the local copy", async () => {
  const root = await tempRoot();
  const { io, execs } = fakeIo(root);
  assert.equal(await runTwin(args(["sync", "vps"], { domains: "shop.example" }), io), 0);
  assert.equal(execs[0][0], "scp");
  assert.deepEqual(execs[1].slice(0, 3), ["ssh", "vps", "--"]);
  assert.ok(execs[1].includes("--activate"));
  await assert.rejects(stat(join(root, "twin", "sync-bundle.json")));
  assert.equal(
    await runTwin(args(["sync", "-oProxyCommand=x"], { domains: "shop.example" }), io),
    2,
  );
});

test("writeSealed replaces a file with mode 0600", { skip: !posix }, async () => {
  const root = await tempRoot();
  const path = join(root, "f.json");
  await writeFile(path, "old");
  await chmod(path, 0o644);
  await writeSealed(path, "new");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});
