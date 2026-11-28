import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A stand-in for `secret-tool` (the Linux Secret Service CLI) that keeps items in one JSON file,
// so tests on any OS run the real keychain code path through GRAFT_KEYCHAIN_HELPER without the
// machine's own keychain. It speaks exactly the calls OsKeychain makes.

export async function fakeKeychain(t) {
  const dir = await mkdtemp(join(tmpdir(), "fake-keychain-"));
  const state = join(dir, "items.json");
  const helper = join(dir, "secret-tool.mjs");
  await writeFile(state, "{}");
  await writeFile(
    helper,
    `import { readFileSync, writeFileSync } from "node:fs";
const path = ${JSON.stringify(state)};
const items = JSON.parse(readFileSync(path, "utf8"));
const [, action, ...rest] = process.argv.slice(2);
const key = rest.at(-3) + "|" + rest.at(-1);
if (action === "store") {
  items[key] = readFileSync(0, "utf8");
  writeFileSync(path, JSON.stringify(items));
} else if (action === "clear") {
  delete items[key];
  writeFileSync(path, JSON.stringify(items));
} else if (action === "lookup") {
  if (items[key] === undefined) process.exit(1);
  process.stdout.write(items[key]);
}
`,
  );
  const previous = process.env.GRAFT_KEYCHAIN_HELPER;
  process.env.GRAFT_KEYCHAIN_HELPER = helper;
  const restore = async () => {
    if (previous === undefined) delete process.env.GRAFT_KEYCHAIN_HELPER;
    else process.env.GRAFT_KEYCHAIN_HELPER = previous;
    await rm(dir, { recursive: true, force: true });
  };
  t?.after(restore);
  return { helper, state, env: { GRAFT_KEYCHAIN_HELPER: helper }, restore };
}
