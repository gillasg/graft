// Builds the whole workspace in one topological pass: every package starts as soon as the packages
// it imports are built, so independent builds run side by side instead of one after another. This
// replaces the fixed chain that ran about a dozen TypeScript compiles strictly in sequence.
//
// The graph is the one pnpm already knows from each package's `workspace:*` dependencies, so a new
// package with a `build` script joins the right place with no list here to update. `@graft/browser`
// is excluded because it is a folder of packages, not a package itself (its own `build` script
// would recurse).
//
// `help-write.js` needs the built CLI and the built browserkit bridge, so it runs once after the
// workspace pass. It writes `apps/cli/dist/help.json`, which `graft --help` and its tests read.
//
// Works the same on Linux, macOS and Windows: no shell syntax, and pnpm is reached through the
// entry npm was started with.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pnpmEntry = process.env.npm_execpath;

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

// pnpm's entry is a JS file when pnpm came from npm or corepack, but the standalone install
// (`@pnpm/exe`, the usual one on macOS) is a native binary that node cannot load as a script.
function pnpm(args) {
  if (!pnpmEntry) return run("pnpm", args);
  return /\.[cm]?js$/i.test(pnpmEntry)
    ? run(process.execPath, [pnpmEntry, ...args])
    : run(pnpmEntry, args);
}

const begun = Date.now();

// Six builds at once keeps a 4-vCPU runner busy without swapping: TypeScript compiles are
// single-threaded, and the heaviest packages sit near the end of the graph anyway.
const workspace = await pnpm([
  "-r",
  "--workspace-concurrency=6",
  "--filter",
  "!@graft/browser",
  "run",
  "build",
]);
if (workspace !== 0) {
  process.stderr.write("build failed: a workspace package did not build\n");
  process.exit(workspace);
}
const compiled = ((Date.now() - begun) / 1000).toFixed(1);
process.stdout.write(`build workspace: ${compiled}s\n`);

const help = await run(process.execPath, ["apps/cli/dist/help-write.js"]);
if (help !== 0) {
  process.stderr.write("build failed: the CLI help index was not written\n");
  process.exit(help);
}
process.stdout.write(`build total: ${((Date.now() - begun) / 1000).toFixed(1)}s\n`);
