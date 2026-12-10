// The stuck "Working" pill: the daemon's attention snapshot is the heartbeat that tells the
// extension which chats still have a run. Every chat it reports idle (or no longer reports at
// all) must lose its agent cursor and pill, even when this worker never saw the run start —
// the transition-only sweep missed restarts, vanished chats and disconnects.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const app = fileURLToPath(new URL("../", import.meta.url));

async function bundleCompletion() {
  const directory = await mkdtemp(join(tmpdir(), "graft-lifecycle-"));
  const outfile = join(directory, "bundle.mjs");
  await build({
    entryPoints: [join(app, "src/completion-notifications.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "only-real-entry",
        setup(b) {
          b.onResolve({ filter: /native-browser-cursor(\.js)?$/ }, () => ({
            path: "cursor",
            namespace: "stub",
          }));
          b.onResolve({ filter: /orb-worker(\.js)?$/ }, () => ({ path: "orb", namespace: "stub" }));
          b.onResolve({ filter: /@graft\/protocol$/ }, () => ({
            path: "protocol",
            namespace: "stub",
          }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents:
              args.path === "cursor"
                ? "export const clearAgentCursors = () => Promise.resolve();"
                : args.path === "orb"
                  ? "export const presentAsk = () => Promise.resolve();"
                  : "const no = { safeParse: () => ({ success: false }) }; " +
                    "export const CoreAttentionAlertSchema = no; " +
                    "export const CoreAttentionClaimSchema = no; " +
                    "export const CoreAttentionSnapshotSchema = no; " +
                    "export const CoreAttentionRequestSchema = no;",
          }));
        },
      },
    ],
  });
  globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener: () => undefined } },
    notifications: { onClicked: { addListener: () => undefined } },
  };
  const module = await import(pathToFileURL(outfile).href);
  await rm(directory, { recursive: true, force: true });
  return module;
}

test("every idle or vanished chat in the heartbeat sweeps its cursor, working ones never", async () => {
  const { sweepChatIds } = await bundleCompletion();
  const chats = [
    { chatId: "run-a", working: true },
    { chatId: "idle-b", working: false },
    { chatId: "asking-c", working: false, asking: "Which one?" },
    { chatId: "idle-d", working: false, asking: null },
  ];
  const existing = {
    "graft-chat-working-run-a": "working",
    "graft-chat-working-idle-b": "working",
    "graft-chat-working-gone-e": "working",
    "piper-unread-gone-e": "done",
    "graft-completion-id-gone-f": "x",
    "graft-asking-gone-f": "Which?",
    "unrelated-key": "keep",
  };
  assert.deepEqual(sweepChatIds(chats, existing), ["idle-b", "idle-d", "gone-e", "gone-f"]);
});

test("a first heartbeat after a worker restart still sweeps idle chats it never saw working", async () => {
  const { sweepChatIds } = await bundleCompletion();
  assert.deepEqual(sweepChatIds([{ chatId: "idle-b", working: false }], {}), ["idle-b"]);
  assert.deepEqual(sweepChatIds([{ chatId: "run-a", working: true }], {}), []);
});

test("the executor link dropping sweeps cursors without releasing the sessions cells rebind to", async () => {
  const worker = await readFile(join(app, "src/native-worker.ts"), "utf8");
  const drop = worker.slice(worker.indexOf("function dropExecutor"));
  const current = drop.slice(drop.indexOf("if (executor === connection)"));
  const block = current.slice(0, current.indexOf("scheduleExecutorReconnect"));
  assert.match(block, /void clearAgentCursors\(\)/, "a dropped link clears every pill and cursor");
  assert.doesNotMatch(
    block,
    /releaseBrowserSessions|releaseBrowserExecutor/,
    "owners and cells survive the drop: a reconnecting run rebinds and repaints",
  );
  assert.match(worker, /clearAgentCursors/, "the worker imports the sweep it runs on disconnect");
});

test("turning the cursor off in settings sweeps painted pills at once", async () => {
  const settings = await readFile(join(app, "src/native-worker-settings.ts"), "utf8");
  assert.match(
    settings,
    /set\.hideAgentCursor === true\) void clearAgentCursors\(\)/,
    "the CLI settings path clears every painted pill when the cursor is hidden",
  );
  const worker = await readFile(join(app, "src/native-worker.ts"), "utf8");
  assert.match(
    worker,
    /registerSetting\("cursor"[\s\S]{0,600}value === "hidden"\) await clearAgentCursors\(\)/,
    "the cursor setting clears every painted pill when hidden",
  );
});
