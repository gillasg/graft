// A browser job's end is a terminal path for its tabs' pill and cursor: finished, lost,
// cancelled (bulk or single) and timed-out alike, the surface leaves with the job once no
// sibling job of the chat is still running.
import assert from "node:assert/strict";
import test from "node:test";

const scripts = [];
globalThis.chrome = {
  runtime: { id: "test", getURL: (path) => "chrome-extension://test/" + path },
  storage: {
    local: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
    session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
  },
  tabs: {
    onRemoved: { addListener: () => undefined },
    onActivated: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
    get: async () => undefined,
  },
  alarms: { create: async () => undefined, onAlarm: { addListener: () => undefined } },
  windows: { getLastFocused: async () => undefined },
  tabGroups: { TAB_GROUP_ID_NONE: -1 },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
    setTitle: async () => undefined,
  },
  scripting: {
    executeScript: async (options) => {
      scripts.push(options);
      return [{ result: true }];
    },
    registerContentScripts: async () => undefined,
  },
};

const cursor = await import("../dist/native-browser-cursor.js");
const session = await import("../dist/native-browser-session.js");
const { jobs, emptyJob } = await import("../dist/code-runtime-jobs.js");
const { jobCall, cancelJobs, finishJob } = await import("../dist/code-runtime-job-control.js");
const { bindRealmSocket, handleRealmFrame } = await import("../dist/code-realm-link.js");
const { REALM_OP_REPLY } = await import("../dist/code-realm-frames.js");

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const removalsFor = (tabId) =>
  scripts.filter((options) => options.target?.tabId === tabId && typeof options.func === "function")
    .length;
const cellFor = (chatId) => ({ run: { chatId } });
const runningJob = (jobId, chatId) => {
  const job = emptyJob(jobId, chatId, 1);
  job.status = "running";
  job.done = false;
  jobs.set(jobId, job);
  return job;
};

test("cancelling a chat's jobs sweeps the pill and cursor they painted", async () => {
  session.bindBrowserSession(31, "chat-j");
  cursor.showAgentCursor({ tabId: 31 }, 200, 160, false, { caption: "Working" });
  await settle();
  runningJob("job-cancel", "chat-j");
  const before = removalsFor(31);
  cancelJobs("chat-j");
  await settle();
  assert.equal(removalsFor(31), before + 1, "the cancelled job's tabs lose their pill at once");
  assert.equal(cursor.trackedCursorTabs("chat-j").includes(31), false);
});

test("cancelling one job through browser.job sweeps its chat's surface", async () => {
  session.bindBrowserSession(32, "chat-k");
  cursor.showAgentCaption({ tabId: 32 }, "Reading the page");
  await settle();
  const job = runningJob("job-one", "chat-k");
  const before = removalsFor(32);
  await jobCall(cellFor("chat-k"), { action: "cancel", jobId: "job-one" });
  assert.equal(job.status, "cancelled");
  assert.equal(removalsFor(32), before + 1, "a single-job cancel is a terminal path too");
});

test("a finished job waits for its running siblings before the sweep", async () => {
  session.bindBrowserSession(33, "chat-l");
  cursor.showAgentCursor({ tabId: 33 }, 180, 140, false, { caption: "Working" });
  await settle();
  runningJob("job-a", "chat-l");
  runningJob("job-b", "chat-l");
  const before = removalsFor(33);
  finishJob({ jobId: "job-a", value: { results: [] } });
  await settle();
  assert.equal(removalsFor(33), before, "a sibling job is still painting in this chat");
  finishJob({ jobId: "job-b", value: { results: [] } });
  await settle();
  assert.equal(removalsFor(33), before + 1, "the last job's end takes the surface away");
});

test("a job whose realm stops answering times out lost and sweeps with it", async (t) => {
  session.bindBrowserSession(34, "chat-m");
  cursor.showAgentCaption({ tabId: 34 }, "Waiting for the sweep");
  await settle();
  // A realm socket that answers every operation at once: the resume goes through, and only
  // the job's own silence budget (mocked below) can end it.
  const socket = {
    readyState: 1,
    send(data) {
      const op = JSON.parse(data);
      handleRealmFrame(socket, { kind: REALM_OP_REPLY, opId: op.opId, value: {} }, () => undefined);
    },
  };
  bindRealmSocket(socket);
  const job = runningJob("job-lost", "chat-m");
  job.status = "lost";
  job.items = ["one"];
  job.fn = "() => ({})";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = removalsFor(34);
  await jobCall(cellFor("chat-m"), { action: "resume", jobId: "job-lost" });
  assert.equal(job.status, "running");
  // Default budget: 120 s per item over one item, plus slack — past it the job is lost.
  t.mock.timers.tick(200_000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  t.mock.timers.reset();
  assert.equal(job.status, "lost", "the unfired resume timed out as lost");
  assert.equal(removalsFor(34), before + 1, "the timeout took the pill and cursor away");
  assert.equal(cursor.trackedCursorTabs("chat-m").includes(34), false);
});

test("a job that cannot start sweeps the surface its chat painted", async () => {
  session.bindBrowserSession(35, "chat-start-fail");
  cursor.showAgentCaption({ tabId: 35 }, "Starting the job");
  await settle();
  bindRealmSocket({
    readyState: 1,
    send() {
      throw new Error("link down");
    },
  });
  const before = removalsFor(35);
  await assert.rejects(
    jobCall(cellFor("chat-start-fail"), {
      action: "start",
      items: ["one"],
      fn: "() => ({})",
    }),
  );
  await settle();
  assert.equal(removalsFor(35), before + 1, "the failed start took the pill and cursor away");
  assert.equal(cursor.trackedCursorTabs("chat-start-fail").includes(35), false);
});

test("resuming a job with nothing left completes it and sweeps", async () => {
  session.bindBrowserSession(36, "chat-resume-done");
  cursor.showAgentCaption({ tabId: 36 }, "Reading the page");
  await settle();
  const job = runningJob("job-done", "chat-resume-done");
  job.status = "lost";
  job.items = ["one"];
  job.fn = "() => ({})";
  job.results = [{ outcome: "ok" }];
  const before = removalsFor(36);
  const state = await jobCall(cellFor("chat-resume-done"), {
    action: "resume",
    jobId: "job-done",
  });
  assert.equal(state.status, "complete");
  assert.equal(job.status, "complete");
  await settle();
  assert.equal(removalsFor(36), before + 1, "the completed resume took the pill away");
  assert.equal(cursor.trackedCursorTabs("chat-resume-done").includes(36), false);
});

test("a resume the realm never takes is lost again and sweeps with it", async () => {
  session.bindBrowserSession(37, "chat-resume-fail");
  cursor.showAgentCaption({ tabId: 37 }, "Reading the page");
  await settle();
  const job = runningJob("job-resume-fail", "chat-resume-fail");
  job.status = "lost";
  job.total = 2;
  job.items = ["one", "two"];
  job.fn = "() => ({})";
  job.results = [{ outcome: "ok" }];
  bindRealmSocket({
    readyState: 1,
    send() {
      throw new Error("link down");
    },
  });
  const before = removalsFor(37);
  await assert.rejects(
    jobCall(cellFor("chat-resume-fail"), { action: "resume", jobId: "job-resume-fail" }),
  );
  await settle();
  assert.equal(job.status, "lost", "the refused resume is lost and resumable, not running");
  assert.equal(removalsFor(37), before + 1, "the refused resume took the pill away");
  assert.equal(cursor.trackedCursorTabs("chat-resume-fail").includes(37), false);
});
